import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { runProcess } from "./process.js";
import { discoveryGitEnv } from "./git-env.js";
import { InvalidRepositoryPathError } from "./paths.js";

/**
 * Git-established worktree identity. Unlike filesystem marker inference,
 * these values come from Git itself running in a locked environment, so a
 * forged `.git` file, `commondir` pointer or `core.worktree` override
 * cannot silently redirect the operations built on top of them.
 */
export interface GitWorktreeIdentity {
  /** Effective top level, canonicalized. */
  topLevel: string;
  /** Effective git dir, canonicalized. */
  gitDir: string;
  /** Effective common dir, canonicalized. */
  commonDir: string;
  /** True when inside a work tree (never bare). */
  insideWorkTree: boolean;
}

const DISCOVERY_TIMEOUT_MS = 15_000;
/** `rev-parse` answers are a single short path. */
const DISCOVERY_OUTPUT_BYTES = 64 * 1024;
/**
 * The worktree registry grows with every `git worktree add` against the
 * shared repository and nothing here prunes it, so the listing needs headroom
 * far beyond a `rev-parse` answer: exceeding the cap is a hard failure, and
 * because every issue-worktree validation parses the *whole* list it would
 * brick the orchestrator outright rather than degrade.
 */
const WORKTREE_LIST_OUTPUT_BYTES = 4 * 1024 * 1024;

function fail(message: string): never {
  throw new InvalidRepositoryPathError(message);
}

async function revParse(cwd: string, ...args: string[]): Promise<string> {
  try {
    const result = await runProcess("git", ["rev-parse", ...args], {
      cwd,
      env: discoveryGitEnv(),
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      maxOutputBytes: DISCOVERY_OUTPUT_BYTES
    });
    return result.stdout.trim();
  } catch (error) {
    fail(`Git identity discovery failed in ${cwd}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function canonical(cwd: string, candidate: string, what: string): Promise<string> {
  const absolute = isAbsolute(candidate) ? candidate : resolve(cwd, candidate);
  try {
    return await realpath(absolute);
  } catch {
    fail(`Git-reported ${what} cannot be resolved (${candidate}): ${cwd}`);
  }
}

/** Ask Git who it thinks the worktree at `cwd` is. Fails closed. */
export async function readGitIdentity(cwd: string): Promise<GitWorktreeIdentity> {
  const [topLevelRaw, gitDirRaw, commonDirRaw, insideRaw] = await Promise.all([
    revParse(cwd, "--show-toplevel"),
    revParse(cwd, "--absolute-git-dir"),
    revParse(cwd, "--git-common-dir"),
    revParse(cwd, "--is-inside-work-tree")
  ]);
  const [topLevel, gitDir, commonDir] = await Promise.all([
    canonical(cwd, topLevelRaw, "top level"),
    canonical(cwd, gitDirRaw, "git dir"),
    canonical(cwd, commonDirRaw, "common dir")
  ]);
  return { topLevel, gitDir, commonDir, insideWorkTree: insideRaw === "true" };
}

/**
 * True when `adminDir` is a linked worktree's admin dir for `commonDir`, i.e.
 * it sits directly beneath that common dir's `worktrees/` folder. Shared by
 * the Git-authoritative identity check and the filesystem pre-filter in
 * `paths.ts` so the two validators cannot drift apart on what they accept.
 * Both arguments must already be canonical.
 */
export function isDirectlyUnderWorktreesFolder(commonDir: string, adminDir: string): boolean {
  const placement = relative(commonDir, adminDir).split(sep);
  return placement.length === 2 && placement[0] === "worktrees" && !!placement[1] && placement[1] !== "..";
}

export interface WorktreeRecord {
  path: string;
  head: string;
  branch: string | null;
  bare: boolean;
  detached: boolean;
  /** Standard `locked` field (reason, if any, is not load-bearing). */
  locked: boolean;
  /** Standard `prunable` field marking a stale registration. */
  prunable: boolean;
}

/**
 * Parse `git worktree list --porcelain -z` exactly: NUL-separated tokens,
 * no line/substring matching, so paths with quoting, spaces or newlines
 * compare correctly. The standard `locked` and `prunable` fields are accepted
 * both bare and with a trailing reason (git emits, for example, `prunable
 * gitdir file points to non-existent location`); genuinely unknown tokens
 * fail closed.
 */
export function parseWorktreeListPorcelainZ(output: string): WorktreeRecord[] {
  const records: WorktreeRecord[] = [];
  let current: WorktreeRecord | null = null;
  for (const token of output.split(String.fromCharCode(0))) {
    if (!token) continue;
    if (token.startsWith("worktree ")) {
      current = { path: token.slice("worktree ".length), head: "", branch: null, bare: false, detached: false, locked: false, prunable: false };
      records.push(current);
    } else if (current && token.startsWith("HEAD ")) {
      current.head = token.slice("HEAD ".length);
    } else if (current && token.startsWith("branch ")) {
      current.branch = token.slice("branch ".length).replace(/^refs\/heads\//, "");
    } else if (current && token === "bare") {
      current.bare = true;
    } else if (current && token === "detached") {
      current.detached = true;
    } else if (current && (token === "locked" || token.startsWith("locked "))) {
      current.locked = true;
    } else if (current && (token === "prunable" || token.startsWith("prunable "))) {
      current.prunable = true;
    } else {
      fail(`Unrecognized git worktree list entry: ${JSON.stringify(token.slice(0, 120))}`);
    }
  }
  for (const record of records) {
    if (!record.path) fail("Incomplete git worktree list entry.");
    // Git prints HEAD only for checked-out worktrees; a bare registration is
    // just `worktree <path>` + `bare`, so requiring HEAD there would reject
    // every listing taken from a repository with a bare entry.
    if (!record.bare && !record.head) fail("Incomplete git worktree list entry.");
  }
  return records;
}

/** Registered worktrees per Git itself, canonicalized where resolvable. */
export async function listRegisteredWorktrees(cwd: string): Promise<string[]> {
  let output: string;
  try {
    const result = await runProcess("git", ["worktree", "list", "--porcelain", "-z"], {
      cwd,
      env: discoveryGitEnv(),
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      maxOutputBytes: WORKTREE_LIST_OUTPUT_BYTES
    });
    output = result.stdout;
  } catch (error) {
    fail(`Git worktree registration lookup failed in ${cwd}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const paths: string[] = [];
  for (const record of parseWorktreeListPorcelainZ(output)) {
    try {
      paths.push(await realpath(record.path));
    } catch {
      // Stale registration entry: not a match, keep looking.
    }
  }
  return paths;
}

/**
 * Prove the directory at `root` is the top level of the Git worktree Git
 * itself reports, suitable either as a main checkout (common dir is its own
 * `.git`) or a linked checkout (common dir is a real common directory).
 * Unborn-HEAD repositories are accepted: worktree-ness, not commit
 * existence, is established here; base revisions remain preflight's job.
 */
export async function assertGitWorktreeIdentity(root: string): Promise<GitWorktreeIdentity> {
  const identity = await readGitIdentity(root);
  if (!identity.insideWorkTree) fail(`Git reports ${root} is not inside a work tree.`);
  if (identity.topLevel !== root) {
    fail(`Git-effective top level ${identity.topLevel} does not match the configured repository ${root}.`);
  }
  const ownGitDir = `${root}/.git`;
  if (identity.gitDir === ownGitDir && identity.commonDir === ownGitDir) return identity;
  // Linked checkout: the common dir must be a real common directory, i.e.
  // the admin dir sits directly beneath its `worktrees/` folder.
  if (!isDirectlyUnderWorktreesFolder(identity.commonDir, identity.gitDir)) {
    fail(`Git-effective worktree admin dir ${identity.gitDir} is not registered under its common dir ${identity.commonDir}.`);
  }
  const registered = await listRegisteredWorktrees(root);
  if (!registered.includes(root)) {
    fail(`Git does not list ${root} as a registered worktree.`);
  }
  return identity;
}

/** Current branch of a checked-out worktree. Detached or unborn HEAD fails. */
export async function readWorktreeBranch(cwd: string): Promise<string> {
  const branch = await revParse(cwd, "--abbrev-ref", "HEAD");
  if (!branch || branch === "HEAD") fail(`Git worktree at ${cwd} has no checked-out branch.`);
  return branch;
}

/** Directory holding isolated per-issue worktrees, beside the repository. */
export const ISSUE_WORKTREE_DIR = ".dev-orchestrator-worktrees";

export function expectedIssueWorktreePath(repoRoot: string, issueNumber: number): string {
  return join(dirname(repoRoot), ISSUE_WORKTREE_DIR, `${basename(repoRoot)}-issue-${issueNumber}`);
}

export interface IssueWorktreeExpectation {
  repoRoot: string;
  worktreePath: string;
  issueNumber: number;
  branch: string;
}

export interface ValidatedWorktree {
  /** Canonical worktree path. Every later operation must target exactly this. */
  canonicalWorktree: string;
  /** Canonical Git admin dir from validation-time identity. Binds orchestrator
   * Git invocations (`--git-dir`) so a later `.git`-pointer swap cannot
   * redirect them; refreshed by every re-proof, never cached across one. */
  gitDir: string;
  /** Canonical common dir shared with the configured repository. */
  commonDir: string;
  /** Directory identity for cheap re-checks: replacement is detected even when the path resolves again. */
  dev: number;
  ino: number;
}

/**
 * Prove a (possibly pre-existing) issue worktree belongs to this run:
 * exact expected path, real directory (never a symlink), Git-effective
 * top level equals the path, checked-out branch matches, registered with
 * Git, and sharing the configured repository's common dir. Any mismatch
 * fails closed before harness, Git-mutation or SHA-acceptance use.
 */
export async function assertIssueWorktree(expectation: IssueWorktreeExpectation): Promise<ValidatedWorktree> {
  const { repoRoot, worktreePath, issueNumber, branch } = expectation;
  const expected = expectedIssueWorktreePath(repoRoot, issueNumber);
  if (worktreePath !== expected) {
    fail(`Issue worktree path ${worktreePath} does not match the expected isolated location ${expected}.`);
  }
  let info;
  try {
    info = await lstat(worktreePath);
  } catch {
    fail(`Issue worktree does not exist: ${worktreePath}`);
  }
  if (info.isSymbolicLink()) fail(`Issue worktree is a symlink and is rejected by policy: ${worktreePath}`);
  if (!info.isDirectory()) fail(`Issue worktree is not a directory: ${worktreePath}`);
  let canonicalWorktree: string;
  try {
    canonicalWorktree = await realpath(worktreePath);
  } catch {
    fail(`Issue worktree cannot be resolved: ${worktreePath}`);
  }
  if (canonicalWorktree !== worktreePath) {
    fail(`Issue worktree resolves outside its expected location: ${worktreePath}`);
  }
  const [worktreeIdentity, repoIdentity] = await Promise.all([
    readGitIdentity(canonicalWorktree),
    readGitIdentity(repoRoot)
  ]);
  if (!worktreeIdentity.insideWorkTree) fail(`Git reports ${canonicalWorktree} is not inside a work tree.`);
  if (worktreeIdentity.topLevel !== canonicalWorktree) {
    fail(`Git-effective top level ${worktreeIdentity.topLevel} does not match the issue worktree ${canonicalWorktree}.`);
  }
  if (worktreeIdentity.commonDir !== repoIdentity.commonDir) {
    fail(`Issue worktree common dir ${worktreeIdentity.commonDir} does not match the repository common dir ${repoIdentity.commonDir}.`);
  }
  const actualBranch = await readWorktreeBranch(canonicalWorktree);
  if (actualBranch !== branch) {
    fail(`Issue worktree branch ${actualBranch} does not match the run branch ${branch}.`);
  }
  const registered = await listRegisteredWorktrees(repoRoot);
  if (!registered.includes(canonicalWorktree)) {
    fail(`Git does not list ${canonicalWorktree} as a registered worktree of ${repoRoot}.`);
  }
  return { canonicalWorktree, gitDir: worktreeIdentity.gitDir, commonDir: worktreeIdentity.commonDir, dev: info.dev, ino: info.ino };
}
