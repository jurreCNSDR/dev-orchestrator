import { constants } from "node:fs";
import { access, lstat, open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readBoundedFile } from "./bounded-file.js";
import { assertGitWorktreeIdentity, isDirectlyUnderWorktreesFolder } from "./git-identity.js";
import { walkAncestorsSymlinkFree } from "./ancestors.js";
import type { OrchestratorConfig } from "./config.js";

/** Size cap for tiny git reference files (`.git` pointers, commondir/gitdir). */
const SMALL_REF_BYTES = 4096;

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
  /**
   * Local workflow state file. Must resolve outside the repository root:
   * a state file inside the target repository leaves it permanently dirty,
   * which then fails preflight cleanliness checks without naming the cause.
   * Optional so read-only diagnostics can resolve repository/record paths
   * without a state value; pass the configured `statePath` (or its default)
   * from every write-capable entry point. Relative values resolve against
   * `baseDir`, like relative repository paths.
   */
  statePath?: string;
  /** Directory relative repository paths resolve against. Defaults to the process working directory. */
  baseDir?: string;
}

export interface ResolvedRepositoryPaths {
  /** Canonical repository root: existing directory, not a symlink, Git worktree top level. */
  repositoryRoot: string;
  /** Canonical Git admin dir from validation-time identity. Binds orchestrator
   * Git invocations (`--git-dir`); in-memory only, never persisted. */
  gitDir: string;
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
 * Read a tiny git reference file with explicit bounds and no symlink
 * following. Anything unreadable, oversized or non-regular fails closed.
 */
async function readSmallRef(path: string, what: string, repositoryRoot: string): Promise<string> {
  try {
    const { data } = await readBoundedFile(path, SMALL_REF_BYTES);
    return data.toString("utf8");
  } catch {
    fail(`${what} is not readable as a bounded regular file (${path}): ${repositoryRoot}`);
  }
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
 *   mid-finalization. For missing files every ancestor up to the repository
 *   root must be contained, symlink-free and a directory.
 * - The state path must resolve outside the repository root. A state file
 *   inside the target repository leaves it permanently dirty, which then
 *   fails preflight cleanliness checks without naming the state file as the
 *   cause. Both lexical and canonical (nearest-existing-ancestor) resolutions
 *   are judged, since the state file need not exist yet and configured paths
 *   may alias the root; pass the configured value.
 * - Finalization re-validates both records against the worktree root
 *   immediately before reading or writing them
 *   (`assertWorktreeRecordBounds`), since the pre-run check cannot cover
 *   the harness window.
 */
export async function resolveRepositoryPaths(input: RepositoryPathInput): Promise<ResolvedRepositoryPaths> {
  const baseDir = input.baseDir ?? process.cwd();
  if (!input.repositoryPath) fail("Configured repository path is empty.");
  const { root: repositoryRoot, gitDir } = await resolveRepositoryRoot(input.repositoryPath, baseDir);
  if (input.statePath !== undefined) await assertStatePathOutsideRepository(input.statePath, repositoryRoot, baseDir);
  const backlogAbs = await resolveRecordPath("backlog", input.backlogPath, repositoryRoot);
  const changelogAbs = await resolveRecordPath("changelog", input.changelogPath, repositoryRoot);
  return {
    repositoryRoot,
    gitDir,
    backlogAbs,
    changelogAbs,
    backlogRel: relative(repositoryRoot, backlogAbs),
    changelogRel: relative(repositoryRoot, changelogAbs)
  };
}

async function resolveRepositoryRoot(configured: string, baseDir: string): Promise<{ root: string; gitDir: string }> {
  if (!configured) fail("Configured repository path is empty.");
  // Strip trailing separators before the leaf inspection so `alias/` cannot
  // resolve through a symlink that bare `alias` would be rejected for.
  const trimmed = configured.length > 1 ? configured.replace(/\/+$/, "") : configured;
  const lexical = isAbsolute(trimmed) ? trimmed : resolve(baseDir, trimmed);
  let info;
  try {
    info = await lstat(lexical);
  } catch {
    fail(`Configured repository path does not exist: ${lexical}`);
  }
  if (info.isSymbolicLink()) fail(`Configured repository path is a symlink and is rejected by policy: ${lexical}`);
  if (!info.isDirectory()) fail(`Configured repository path is not a directory: ${lexical}`);
  let repositoryRoot: string;
  try {
    repositoryRoot = await realpath(lexical);
  } catch {
    fail(`Configured repository path cannot be resolved (it may have been removed): ${lexical}`);
  }
  await assertWorktreeMarker(repositoryRoot);
  // Filesystem markers are a pre-filter only: Git itself is the authority
  // on effective top level, git/common dirs and registration, so forged
  // metadata (commondir pointers, core.worktree) cannot redirect operations.
  // The validated git dir is returned for `--git-dir` binding of all
  // orchestrator Git invocations against this root.
  const identity = await assertGitWorktreeIdentity(repositoryRoot);
  return { root: repositoryRoot, gitDir: identity.gitDir };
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
    const content = await readSmallRef(marker, "Worktree .git pointer", repositoryRoot);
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
 * where `commondir` resolves to an existing directory, the admin dir itself
 * sits directly under that directory's `worktrees/` folder, it carries its
 * own `HEAD`, and `gitdir` back-points at this repository's `.git` file.
 * Existence-only checks accept a forged admin dir (for example
 * `commondir=/victim/.git` with `gitdir=/attacker/.git` in an
 * attacker-owned directory), so the full shape is required here.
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
  const commondir = (await readSmallRef(join(target, "commondir"), "Worktree commondir reference", repositoryRoot)).trim();
  if (!commondir) fail(`Configured repository path worktree commondir reference is empty: ${repositoryRoot}`);
  let commondirInfo;
  try {
    commondirInfo = await lstat(resolve(target, commondir));
  } catch {
    fail(`Configured repository path worktree commondir does not exist (${commondir}): ${repositoryRoot}`);
  }
  if (!commondirInfo.isDirectory()) fail(`Configured repository path worktree commondir is not a directory (${commondir}): ${repositoryRoot}`);
  let adminReal: string;
  let commondirReal: string;
  try {
    adminReal = await realpath(target);
    commondirReal = await realpath(resolve(target, commondir));
  } catch {
    fail(`Configured repository path worktree admin dir cannot be resolved: ${repositoryRoot}`);
  }
  if (!isDirectlyUnderWorktreesFolder(commondirReal, adminReal)) {
    fail(`Configured repository path worktree admin dir is not directly under its commondir worktrees folder (${adminReal}): ${repositoryRoot}`);
  }
  let headInfo;
  try {
    headInfo = await lstat(join(target, "HEAD"));
  } catch {
    fail(`Configured repository path worktree admin dir is missing HEAD (${join(target, "HEAD")}): ${repositoryRoot}`);
  }
  if (headInfo.isSymbolicLink() || !headInfo.isFile()) {
    fail(`Configured repository path worktree HEAD is not a regular file (${join(target, "HEAD")}): ${repositoryRoot}`);
  }
  const backPointer = (await readSmallRef(join(target, "gitdir"), "Worktree gitdir back-pointer", repositoryRoot)).trim();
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
  // Raw traversal is rejected before normalization even when it would stay
  // contained: the documented contract promises rejection, not tolerance.
  if (configured.split("/").includes("..")) {
    fail(`Configured ${kind} path contains path traversal (..) and is rejected by policy: ${configured}`);
  }
  // resolve() keeps absolute record paths absolute and joins relative ones
  // beneath the repository root.
  const lexical = resolve(repositoryRoot, configured);
  if (!isOutsideRoot(repositoryRoot, lexical)) await assertContainedAncestors(kind, configured, lexical, repositoryRoot);
  let link;
  try {
    link = await lstat(lexical);
  } catch {
    // Without an on-disk target there is no canonical location, so the
    // lexical location and every ancestor up to the repository root must
    // already be contained and symlink-free.
    await assertContainedAncestors(kind, configured, lexical, repositoryRoot);
    fail(`Configured ${kind} path does not exist: ${lexical}`);
  }
  if (link.isSymbolicLink()) fail(`Configured ${kind} path is a symlink and is rejected by policy: ${lexical}`);
  if (!link.isFile()) fail(`Configured ${kind} path is not a regular file: ${lexical}`);
  // Canonical containment is authoritative: it judges absolute paths by where
  // they actually resolve (tolerating equivalent prefixes such as /var versus
  // /private/var) while rejecting escapes through linked directories.
  let canonical: string;
  try {
    canonical = await realpath(lexical);
  } catch {
    fail(`Configured ${kind} path cannot be resolved (it may have been removed): ${lexical}`);
  }
  if (isOutsideRoot(repositoryRoot, canonical)) {
    fail(`Configured ${kind} path escapes the repository root (${repositoryRoot}): ${configured}`);
  }
  try {
    await access(canonical, constants.R_OK);
  } catch {
    fail(`Configured ${kind} path is not readable: ${lexical}`);
  }
  // Confirm the target is still a regular file after symlink resolution.
  try {
    const target = await stat(canonical);
    if (!target.isFile()) fail(`Configured ${kind} path is not a regular file: ${lexical}`);
  } catch (error) {
    if (error instanceof InvalidRepositoryPathError) throw error;
    fail(`Configured ${kind} path cannot be inspected (it may have been removed): ${lexical}`);
  }
  return canonical;
}

function isOutsideRoot(repositoryRoot: string, candidate: string): boolean {
  const outward = relative(repositoryRoot, candidate);
  return outward === "" || outward === ".." || outward.startsWith(`..${sep}`) || isAbsolute(outward);
}

/**
 * Reject a state path that resolves inside the repository root (issue #32).
 * The state file is untracked local workflow state: inside the target
 * repository it leaves that repository permanently dirty, so `git status`
 * is never clean and every later preflight fails with "Target repository
 * has uncommitted changes" without naming the state file as the cause.
 * Both the lexical resolution (relative values resolve against `baseDir`)
 * and the canonical resolution through the nearest existing ancestor are
 * judged: the state file or its parents need not exist yet, and either
 * view resolving inside fails closed. Canonicalization matters on hosts
 * where the configured path aliases the root (for example `/var` versus
 * `/private/var` on macOS), which a purely lexical comparison misses.
 */
export async function assertStatePathOutsideRepository(statePath: string, repositoryRoot: string, baseDir: string = process.cwd()): Promise<void> {
  if (!statePath) fail("Configured state path is empty.");
  const lexical = isAbsolute(statePath) ? statePath : resolve(baseDir, statePath);
  const candidates = [lexical, await canonicalizeExistingBase(lexical)];
  for (const candidate of candidates) {
    const outward = relative(repositoryRoot, candidate);
    const inside = outward === "" || (outward !== ".." && !outward.startsWith(`..${sep}`) && !isAbsolute(outward));
    if (inside) {
      fail(`Configured state path resolves inside the target repository (${lexical} within ${repositoryRoot}). Keep the state file outside the target repository; otherwise the repository is permanently dirty and preflight fails with "Target repository has uncommitted changes".`);
    }
  }
}

/**
 * Resolve the canonical location of a path that may not exist yet by
 * resolving the nearest existing ancestor and rejoining the remainder.
 * Falls back to the input when nothing up to the filesystem root resolves.
 */
async function canonicalizeExistingBase(lexical: string): Promise<string> {
  let current = lexical;
  const suffix: string[] = [];
  for (let depth = 0; depth <= 100; depth += 1) {
    try {
      const canonicalBase = await realpath(current);
      return suffix.length ? join(canonicalBase, ...suffix) : canonicalBase;
    } catch {
      const parent = dirname(current);
      if (parent === current) return lexical;
      const base = current.slice(parent.length + 1);
      if (!base) return lexical;
      suffix.unshift(base);
      current = parent;
    }
  }
  return lexical;
}

/**
 * Walk every ancestor of a missing record path up to (excluding) the
 * repository root. Checking only the immediate parent misses nested links
 * such as `docs/sub` pointing outside while the record itself is absent:
 * each existing component must be contained, symlink-free and a directory.
 * Missing components are skipped so the walk still reaches the root.
 */
async function assertContainedAncestors(kind: string, configured: string, lexical: string, repositoryRoot: string): Promise<void> {
  await walkAncestorsSymlinkFree({
    start: dirname(lexical),
    stop: repositoryRoot,
    inspectStop: false,
    // A record path need not exist yet, so an ancestor that cannot be
    // stat-ed is skipped rather than rejected; the walk still reaches the root.
    failOnUnreadable: false,
    inspect: (dir) => {
      if (isOutsideRoot(repositoryRoot, dir)) {
        fail(`Configured ${kind} path escapes the repository root (${repositoryRoot}): ${configured}`);
      }
    },
    fail: (problem, dir) => {
      switch (problem) {
        case "symlink":
          fail(`Configured ${kind} path ancestor is a symlink and is rejected by policy: ${dir}`);
          break;
        case "not-directory":
          fail(`Configured ${kind} path ancestor is not a directory: ${dir}`);
          break;
        case "too-deep":
          fail(`Configured ${kind} path ancestry is too deep to validate: ${lexical}`);
          break;
        case "unreadable":
          // failOnUnreadable is false, so the walker never reports this.
          fail(`Configured ${kind} path ancestor cannot be inspected: ${dir}`);
      }
    }
  });
}

/**
 * Re-validate finalization record paths against an established worktree
 * binding immediately before they are read or written. The binding is
 * captured from a validated worktree and never re-derived here: comparing
 * the current directory identity (canonical destination plus device and
 * inode) against it rejects rename-replace-substitution that re-resolving
 * the path alone would bless as the new trusted root. The pre-run check
 * cannot cover the harness window, so every violation fails closed.
 */
export interface WorktreeBinding {
  root: string;
  dev: number;
  ino: number;
}

export async function assertWorktreeRecordBounds(
  binding: WorktreeBinding,
  records: { backlogAbs: string; changelogAbs: string }
): Promise<void> {
  let info;
  try {
    info = await lstat(binding.root);
  } catch {
    fail(`Finalization worktree cannot be inspected (it may have been removed): ${binding.root}`);
  }
  if (!info.isDirectory()) fail(`Finalization worktree is not a directory: ${binding.root}`);
  if (info.dev !== binding.dev || info.ino !== binding.ino) {
    fail(`Finalization worktree directory identity changed (expected device/inode no longer match): ${binding.root}`);
  }
  let root: string;
  try {
    root = await realpath(binding.root);
  } catch {
    fail(`Finalization worktree cannot be resolved (it may have been removed): ${binding.root}`);
  }
  if (root !== binding.root) {
    fail(`Finalization worktree canonical destination changed: ${binding.root}`);
  }
  for (const [kind, candidate] of [["backlog", records.backlogAbs], ["changelog", records.changelogAbs]] as const) {
    let link;
    try {
      link = await lstat(candidate);
    } catch {
      fail(`Finalization record ${kind} is missing: ${candidate}`);
    }
    if (link.isSymbolicLink()) fail(`Finalization record ${kind} is a symlink and is rejected by policy: ${candidate}`);
    if (!link.isFile()) fail(`Finalization record ${kind} is not a regular file: ${candidate}`);
    let canonical: string;
    try {
      canonical = await realpath(candidate);
    } catch {
      fail(`Finalization record ${kind} cannot be resolved: ${candidate}`);
    }
    if (isOutsideRoot(root, canonical)) {
      fail(`Finalization record ${kind} escapes the worktree (${root}): ${candidate}`);
    }
    // Open without following symlinks: the last check as close as possible
    // to the actual record read/write.
    let handle;
    try {
      handle = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      if (!(await handle.stat()).isFile()) fail(`Finalization record is not a regular file: ${candidate}`);
    } catch {
      await handle?.close();
      fail(`Finalization record ${kind} is not openable without following symlinks: ${candidate}`);
    }
    await handle.close();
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
    statePath: config.statePath ?? ".dev-orchestrator/run.json",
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
    `GitDir: ${paths.gitDir}`,
    `Backlog: ${paths.backlogAbs} (${paths.backlogRel})`,
    `Changelog: ${paths.changelogAbs} (${paths.changelogRel})`,
    `Worktree: ${worktreePath ?? "not created yet"}`
  ].join("\n");
}
