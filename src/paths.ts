import { constants } from "node:fs";
import { access, lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { OrchestratorConfig } from "./config.js";

export class InvalidRepositoryPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRepositoryPathError";
  }
}

export interface RepositoryPathInput {
  repositoryPath: string;
  backlogPath: string;
  changelogPath: string;
  /** Directory relative repository paths resolve against. Defaults to the process working directory. */
  baseDir?: string;
}

export interface ResolvedRepositoryPaths {
  /** Canonical repository root: existing directory, not a symlink, Git worktree top level. */
  repositoryRoot: string;
  /** Canonical absolute record paths, both contained beneath the repository root. */
  backlogAbs: string;
  changelogAbs: string;
  /** Normalized repository-relative record paths for evidence-boundary comparisons. */
  backlogRel: string;
  changelogRel: string;
}

function fail(message: string): never {
  throw new InvalidRepositoryPathError(message);
}

/**
 * Resolve and validate the configured repository and record paths before any
 * Git, harness or finalization write occurs.
 *
 * Policy (explicit, conservative):
 * - The repository path must exist, must be a directory, and must not itself
 *   be a symlink. It must be the top level of a Git worktree: either a `.git`
 *   directory containing HEAD, or a `.git` file pointing at a linked-worktree
 *   admin dir whose `commondir`/`gitdir` shape back-points at that file.
 * - Record paths may be relative or absolute, but must resolve beneath the
 *   repository root. Absolute escapes and `..` traversal are rejected.
 * - A record path that is itself a symlink is rejected. Canonical
 *   (symlink-resolved) containment is enforced as well, so links that point
 *   outside the repository are rejected even through intermediate directories.
 * - Record paths must reference existing, readable regular files. Missing or
 *   unreadable files fail here with an actionable message rather than
 *   mid-finalization.
 */
export async function resolveRepositoryPaths(input: RepositoryPathInput): Promise<ResolvedRepositoryPaths> {
  const baseDir = input.baseDir ?? process.cwd();
  if (!input.repositoryPath) fail("Configured repository path is empty.");
  const repositoryRoot = await resolveRepositoryRoot(input.repositoryPath, baseDir);
  const backlogAbs = await resolveRecordPath("backlog", input.backlogPath, repositoryRoot);
  const changelogAbs = await resolveRecordPath("changelog", input.changelogPath, repositoryRoot);
  return {
    repositoryRoot,
    backlogAbs,
    changelogAbs,
    backlogRel: relative(repositoryRoot, backlogAbs),
    changelogRel: relative(repositoryRoot, changelogAbs)
  };
}

async function resolveRepositoryRoot(configured: string, baseDir: string): Promise<string> {
  const lexical = isAbsolute(configured) ? configured : resolve(baseDir, configured);
  let info;
  try {
    info = await lstat(lexical);
  } catch {
    fail(`Configured repository path does not exist: ${lexical}`);
  }
  if (info.isSymbolicLink()) fail(`Configured repository path is a symlink and is rejected by policy: ${lexical}`);
  if (!info.isDirectory()) fail(`Configured repository path is not a directory: ${lexical}`);
  const repositoryRoot = await realpath(lexical);
  await assertWorktreeMarker(repositoryRoot);
  return repositoryRoot;
}

/**
 * Prove the canonical root is a Git worktree top level without shelling out:
 * a subprocess-free check cannot hang, ignores PATH shims, and cannot be
 * talked into success by a poisoned `git` binary. A main checkout carries a
 * `.git` directory (required to contain HEAD); a linked worktree carries a
 * `.git` file pointing at its gitdir. Anything else — including a bare
 * repository or a subdirectory of a worktree — is rejected here; genuine git
 * failures still surface loudly from later Git operations.
 */
async function assertWorktreeMarker(repositoryRoot: string): Promise<void> {
  const marker = join(repositoryRoot, ".git");
  let info;
  try {
    info = await lstat(marker);
  } catch {
    fail(`Configured repository path is not an existing Git worktree (no .git marker at top level): ${repositoryRoot}`);
  }
  if (info.isSymbolicLink()) fail(`Configured repository path marker .git is a symlink and is rejected by policy: ${marker}`);
  if (info.isDirectory()) {
    try {
      const head = await lstat(join(marker, "HEAD"));
      if (!head.isFile()) fail(`Configured repository path is not an existing Git worktree (no .git/HEAD file): ${repositoryRoot}`);
    } catch (error) {
      if (error instanceof InvalidRepositoryPathError) throw error;
      fail(`Configured repository path is not an existing Git worktree (no .git/HEAD file): ${repositoryRoot}`);
    }
    return;
  }
  if (info.isFile()) {
    const content = await readFile(marker, "utf8").catch(() => "");
    const prefix = "gitdir:";
    if (!content.startsWith(prefix)) fail(`Configured repository path is not an existing Git worktree (unexpected .git file): ${repositoryRoot}`);
    await assertLinkedWorktreeShape(repositoryRoot, marker, content.slice(prefix.length).trim());
    return;
  }
  fail(`Configured repository path is not an existing Git worktree (unexpected .git marker): ${repositoryRoot}`);
}

/**
 * A linked worktree's `.git` file must point at a real worktree admin dir:
 * a directory (never a symlink) containing `commondir` and `gitdir` files,
 * where `commondir` resolves to an existing directory and `gitdir`
 * back-points at this repository's own `.git` file. An existence-only check
 * accepts a spoofed `.git` file pointing at an unrelated repository's `.git`
 * directory, so the full shape is required here.
 */
async function assertLinkedWorktreeShape(repositoryRoot: string, marker: string, gitdirRef: string): Promise<void> {
  if (!gitdirRef) fail(`Configured repository path is not an existing Git worktree (empty gitdir reference): ${repositoryRoot}`);
  const target = resolve(repositoryRoot, gitdirRef);
  let targetInfo;
  try {
    targetInfo = await lstat(target);
  } catch {
    fail(`Configured repository path worktree gitdir does not exist (${target}): ${repositoryRoot}`);
  }
  if (!targetInfo.isDirectory()) {
    fail(`Configured repository path gitdir reference is not a linked-worktree admin dir (${target}): ${repositoryRoot}`);
  }
  for (const name of ["commondir", "gitdir"] as const) {
    const entry = join(target, name);
    let entryInfo;
    try {
      entryInfo = await lstat(entry);
    } catch {
      fail(`Configured repository path worktree admin dir is missing ${name} (${entry}): ${repositoryRoot}`);
    }
    if (entryInfo.isSymbolicLink() || !entryInfo.isFile()) {
      fail(`Configured repository path worktree ${name} is not a regular file (${entry}): ${repositoryRoot}`);
    }
  }
  const commondir = (await readFile(join(target, "commondir"), "utf8").catch(() => "")).trim();
  if (!commondir) fail(`Configured repository path worktree commondir reference is empty: ${repositoryRoot}`);
  try {
    const commondirInfo = await lstat(resolve(target, commondir));
    if (!commondirInfo.isDirectory()) fail(`Configured repository path worktree commondir is not a directory (${commondir}): ${repositoryRoot}`);
  } catch (error) {
    if (error instanceof InvalidRepositoryPathError) throw error;
    fail(`Configured repository path worktree commondir does not exist (${commondir}): ${repositoryRoot}`);
  }
  const backPointer = (await readFile(join(target, "gitdir"), "utf8").catch(() => "")).trim();
  if (!backPointer) fail(`Configured repository path worktree gitdir back-pointer is empty: ${repositoryRoot}`);
  let backPointsAtMarker = false;
  try {
    backPointsAtMarker = (await realpath(resolve(target, backPointer))) === (await realpath(marker));
  } catch {
    backPointsAtMarker = false;
  }
  if (!backPointsAtMarker) {
    fail(`Configured repository path worktree gitdir does not back-point at ${marker}: ${repositoryRoot}`);
  }
}

async function resolveRecordPath(kind: string, configured: string, repositoryRoot: string): Promise<string> {
  if (!configured) fail(`Configured ${kind} path is empty.`);
  // resolve() keeps absolute record paths absolute and joins relative ones
  // beneath the repository root.
  const lexical = resolve(repositoryRoot, configured);
  let link;
  try {
    link = await lstat(lexical);
  } catch {
    // Without an on-disk target there is no canonical location, so the
    // lexical location must already be contained.
    if (isOutsideRoot(repositoryRoot, lexical)) {
      fail(`Configured ${kind} path escapes the repository root (${repositoryRoot}): ${configured}`);
    }
    await requireContainedParent(kind, configured, lexical, repositoryRoot);
    fail(`Configured ${kind} path does not exist: ${lexical}`);
  }
  if (link.isSymbolicLink()) fail(`Configured ${kind} path is a symlink and is rejected by policy: ${lexical}`);
  if (!link.isFile()) fail(`Configured ${kind} path is not a regular file: ${lexical}`);
  // Canonical containment is authoritative: it judges absolute paths by where
  // they actually resolve (tolerating equivalent prefixes such as /var versus
  // /private/var) while rejecting escapes through linked directories.
  const canonical = await realpath(lexical);
  if (isOutsideRoot(repositoryRoot, canonical)) {
    fail(`Configured ${kind} path escapes the repository root (${repositoryRoot}): ${configured}`);
  }
  try {
    await access(canonical, constants.R_OK);
  } catch {
    fail(`Configured ${kind} path is not readable: ${lexical}`);
  }
  // Confirm the target is still a regular file after symlink resolution.
  const target = await stat(canonical);
  if (!target.isFile()) fail(`Configured ${kind} path is not a regular file: ${lexical}`);
  return canonical;
}

function isOutsideRoot(repositoryRoot: string, candidate: string): boolean {
  const outward = relative(repositoryRoot, candidate);
  return outward === "" || outward === ".." || outward.startsWith(`..${sep}`) || isAbsolute(outward);
}

async function requireContainedParent(kind: string, configured: string, lexical: string, repositoryRoot: string): Promise<void> {
  const parent = dirname(lexical);
  const outward = relative(repositoryRoot, parent);
  if (outward !== "" && (outward === ".." || outward.startsWith(`..${sep}`) || isAbsolute(outward))) {
    fail(`Configured ${kind} path escapes the repository root (${repositoryRoot}): ${configured}`);
  }
  try {
    const parentLink = await lstat(parent);
    if (parentLink.isSymbolicLink()) fail(`Configured ${kind} path parent is a symlink and is rejected by policy: ${parent}`);
  } catch (error) {
    if (error instanceof InvalidRepositoryPathError) throw error;
    // Parent itself is missing; the missing-file error below is more actionable.
  }
}

/**
 * Validate the active configuration in place so every downstream consumer
 * (preflight, worktree, verification, finalization evidence checks,
 * refinement) uses the same canonical repository root and
 * repository-relative record paths. Shared by the runner and the CLI.
 */
export async function normalizeConfigPaths(config: OrchestratorConfig, baseDir?: string): Promise<ResolvedRepositoryPaths> {
  const resolved = await resolveRepositoryPaths({
    repositoryPath: config.repositoryPath,
    backlogPath: config.backlogPath,
    changelogPath: config.changelogPath,
    baseDir
  });
  config.repositoryPath = resolved.repositoryRoot;
  config.backlogPath = resolved.backlogRel;
  config.changelogPath = resolved.changelogRel;
  return resolved;
}

export interface SavedResolvedPaths {
  repositoryRoot: string;
  backlogRel: string;
  changelogRel: string;
}

/**
 * Compare re-resolved configuration paths against the paths persisted when
 * the run was created. Returns human-readable differences, or null when the
 * saved run still targets exactly the configured repository and records.
 */
export function resolvedPathMismatch(resolved: ResolvedRepositoryPaths, saved: SavedResolvedPaths): string | null {
  const differences: string[] = [];
  if (saved.repositoryRoot !== resolved.repositoryRoot) {
    differences.push(`repository root (saved: ${saved.repositoryRoot}, configured: ${resolved.repositoryRoot})`);
  }
  if (saved.backlogRel !== resolved.backlogRel) {
    differences.push(`backlog path (saved: ${saved.backlogRel}, configured: ${resolved.backlogRel})`);
  }
  if (saved.changelogRel !== resolved.changelogRel) {
    differences.push(`changelog path (saved: ${saved.changelogRel}, configured: ${resolved.changelogRel})`);
  }
  return differences.length ? differences.join("; ") : null;
}

/** Single normalized summary printed before any write-capable execution. */
export function formatResolvedPaths(paths: ResolvedRepositoryPaths, worktreePath?: string): string {  return [
    `Repository: ${paths.repositoryRoot}`,
    `Backlog: ${paths.backlogAbs} (${paths.backlogRel})`,
    `Changelog: ${paths.changelogAbs} (${paths.changelogRel})`,
    `Worktree: ${worktreePath ?? "not created yet"}`
  ].join("\n");
}
