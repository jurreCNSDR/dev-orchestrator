import { lstat, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { runProcess as execa } from "./process.js";
import { assertRunning } from "./execution-scope.js";
import { executionGitEnv, repoPinArgs, type GitPin } from "./git-env.js";
import { InvalidRepositoryPathError } from "./paths.js";
import { walkAncestorsSymlinkFree } from "./ancestors.js";
import { hasBacklogRow } from "./backlog.js";

type GitStdio = "inherit" | undefined;

function fail(message: string): never {
  throw new InvalidRepositoryPathError(message);
}

/**
 * Run git with repository selection pinned to validated values: the scrubbed
 * environment removes repository-selection override channels, `--git-dir`
 * binds git-dir discovery (a swapped `.git` pointer cannot redirect the
 * invocation), and `--work-tree` selects the validated worktree even when
 * retained configuration conflicts.
 */
async function git(pin: GitPin, args: string[], options: { stdio?: GitStdio; reject?: boolean; maxOutputBytes?: number } = {}) {
  return execa("git", [...repoPinArgs(pin), ...args], { cwd: pin.worktree, env: executionGitEnv(), ...options });
}

export async function isRepositoryClean(pin: GitPin): Promise<boolean> {
  const { stdout } = await git(pin, ["status", "--porcelain"]);
  return !stdout.trim();
}

export async function ensureCleanRepository(pin: GitPin): Promise<void> {
  if (!(await isRepositoryClean(pin))) {
    throw new Error("Target repository has uncommitted changes.");
  }
}

/** Refresh the remote-tracking base before preflight examines its records. */
export async function fetchBaseBranch(pin: GitPin, baseBranch: string): Promise<void> {
  await git(pin, ["fetch", "origin", baseBranch]);
}

/**
 * Prove an expected worktree destination is safe to create before any
 * mutation (including fetch): the leaf must not exist in any form, and the
 * existing ancestor chain up to (and including) the directory beside the
 * repository root must be symlink-free directories resolving to themselves.
 * A symlinked parent would otherwise receive the checkout outside the
 * intended destination before downstream validation rejects it.
 * Inputs must be canonical (as produced from a validated repository root):
 * equivalent-but-uncannonical aliases would fail the ancestor walk.
 */
async function assertCreatableWorktreeDestination(worktreePath: string, repositoryRoot: string): Promise<void> {
  try {
    await lstat(worktreePath);
    fail(`Issue worktree destination already exists and will not be overwritten: ${worktreePath}`);
  } catch (error) {
    if (error instanceof InvalidRepositoryPathError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      fail(`Issue worktree destination cannot be inspected: ${worktreePath}`);
    }
  }
  await walkAncestorsSymlinkFree({
    start: dirname(resolve(worktreePath)),
    stop: resolve(dirname(repositoryRoot)),
    inspectStop: true,
    failOnUnreadable: true,
    fail: (problem, dir) => {
      switch (problem) {
        case "unreadable":
          fail(`Issue worktree ancestor cannot be inspected: ${dir}`);
          break;
        case "symlink":
          fail(`Issue worktree ancestor is a symlink and is rejected by policy: ${dir}`);
          break;
        case "not-directory":
          fail(`Issue worktree ancestor is not a directory: ${dir}`);
          break;
        case "too-deep":
          fail(`Issue worktree destination ancestry is too deep to validate: ${worktreePath}`);
      }
    }
  });
}

export async function createIssueWorktree(input: {
  pin: GitPin;
  baseBranch: string;
  branch: string;
  worktreePath: string;
  backlogCheck?: { path: string; issueNumber: number };
}): Promise<void> {
  // Destination first: no fetch, directory or registration may precede proof
  // that the checkout cannot land outside the intended destination.
  await assertCreatableWorktreeDestination(input.worktreePath, input.pin.worktree);
  await ensureCleanRepository(input.pin);
  await git(input.pin, ["fetch", "origin", input.baseBranch], { stdio: "inherit" });
  assertRunning();
  // Fetch can advance origin/<baseBranch> after preflight. Recheck before
  // worktree creation so a newer remote snapshot cannot hide a missing row
  // until finalization. This path has no harness or worktree side effects.
  if (input.backlogCheck) {
    const { path, issueNumber } = input.backlogCheck;
    let backlog: string;
    try {
      backlog = await fileAtCommit(input.pin, `origin/${input.baseBranch}`, path);
    } catch {
      throw new MissingWorktreeBacklogRowError(issueNumber, path, input.baseBranch);
    }
    if (!hasBacklogRow(backlog, issueNumber)) {
      throw new MissingWorktreeBacklogRowError(issueNumber, path, input.baseBranch);
    }
  }
  await mkdir(dirname(resolve(input.worktreePath)), { recursive: true });
  await git(input.pin, ["worktree", "add", "-b", input.branch, input.worktreePath, `origin/${input.baseBranch}`], {
    stdio: "inherit"
  });
}

export class MissingWorktreeBacklogRowError extends Error {
  constructor(issueNumber: number, path: string, baseBranch: string) {
    super(`Backlog row for #${issueNumber} not found in ${path} at origin/${baseBranch}. Add "- [ ] #${issueNumber} — ..." to the base branch before running.`);
    this.name = "MissingWorktreeBacklogRowError";
  }
}

/**
 * Best-effort rollback of a worktree this run created but failed to validate:
 * remove the registration, delete the created branch, and remove the stray
 * directory. Never throws: rollback failure must not mask the original
 * validation error. Only ever called for worktrees/branches this run created.
 */
export async function removeCreatedWorktree(input: { pin: GitPin; branch: string; worktreePath: string }): Promise<void> {
  assertRunning();
  await git(input.pin, ["worktree", "remove", "--force", input.worktreePath], { reject: false });
  assertRunning();
  await git(input.pin, ["branch", "-D", input.branch], { reject: false });
  try {
    await rm(resolve(input.worktreePath), { recursive: true, force: true });
  } catch {
    // Stray-directory cleanup is opportunistic only.
  }
}

export async function diffAgainstBase(pin: GitPin, baseBranch: string, maxBytes?: number): Promise<string> {
  if (maxBytes === undefined) {
    const { stdout } = await git(pin, ["diff", `origin/${baseBranch}`]);
    return stdout;
  }
  // Capture-bounded read: a generated change larger than the review-diff
  // budget must block without first materializing up to the 100 MiB process
  // default in memory. Overflow carries only the budget, never diff content.
  const result = await git(pin, ["diff", `origin/${baseBranch}`], { maxOutputBytes: maxBytes, reject: false });
  if (result.failure === "output-limit" || result.truncated) {
    throw new GitDiffOverflowError(maxBytes);
  }
  if (result.failure) {
    throw new Error(`git diff failed (${result.failure})`);
  }
  return result.stdout;
}

/**
 * Thrown when a review diff exceeds its capture budget. The runner maps this
 * to the bounded narrow-or-split blocker with the capped file list; no diff
 * bytes are retained in the error.
 */
export class GitDiffOverflowError extends Error {
  constructor(public readonly maxBytes: number) {
    super(
      `Implementation diff exceeds the ${maxBytes} byte review budget during capture. Narrow the implementation scope or split the issue before review. No review verdict was recorded.`,
    );
    this.name = "GitDiffOverflowError";
  }
}

export async function diffBetween(pin: GitPin, fromRef: string, toRef = "HEAD"): Promise<string> {
  const { stdout } = await git(pin, ["diff", fromRef, toRef]);
  return stdout;
}

/**
 * Anti-amplification ceiling for filename-listing reads (`git diff
 * --name-only`). Generous on purpose: legitimate file lists stay far below
 * it, while a change spanning very many files cannot force the 100 MiB
 * process default into memory before the workflow blocks. Separate from the
 * review-diff product budget.
 */
export const CHANGED_FILES_MAX_BYTES = 1024 * 1024;

export async function changedFilesBetween(pin: GitPin, fromRef: string, toRef = "HEAD", maxBytes: number = CHANGED_FILES_MAX_BYTES): Promise<string[]> {
  // Capture-bounded read like diffAgainstBase: overflow carries only the
  // budget, never filename bytes.
  const result = await git(pin, ["diff", "--name-only", fromRef, toRef], { maxOutputBytes: maxBytes, reject: false });
  if (result.failure === "output-limit" || result.truncated) {
    throw new GitChangedFilesOverflowError(maxBytes);
  }
  if (result.failure) {
    throw new Error(`git diff --name-only failed (${result.failure})`);
  }
  return result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/**
 * Thrown when a changed-file listing exceeds its capture budget. Carries only
 * the budget, never filename bytes. The runner maps this to a concise BLOCKED
 * handoff at each call site.
 */
export class GitChangedFilesOverflowError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`Changed-file list exceeds the ${maxBytes} byte capture bound.`);
    this.name = "GitChangedFilesOverflowError";
  }
}

export async function headSha(pin: GitPin): Promise<string> {
  const { stdout } = await git(pin, ["rev-parse", "HEAD"]);
  return stdout.trim();
}

export async function parentSha(pin: GitPin, commit = "HEAD"): Promise<string | null> {
  const { stdout } = await git(pin, ["rev-parse", `${commit}^`], { reject: false });
  return stdout.trim() || null;
}

export async function workingTreeFiles(pin: GitPin): Promise<string[]> {
  const { stdout } = await git(pin, ["status", "--porcelain", "--untracked-files=all"]);
  return stdout.split(/\r?\n/).map((line) => line.slice(3).trim()).filter(Boolean);
}

export async function fileAtCommit(pin: GitPin, commit: string, path: string): Promise<string> {
  const { stdout } = await git(pin, ["show", `${commit}:${path}`]);
  return stdout;
}

export async function commitAll(pin: GitPin, message: string): Promise<string> {
  await git(pin, ["add", "-A"], { stdio: "inherit" });
  const { stdout } = await git(pin, ["status", "--porcelain"]);
  if (!stdout.trim()) throw new Error("No changes to commit.");
  await git(pin, ["commit", "-m", message], { stdio: "inherit" });
  return headSha(pin);
}

export async function pushBranch(pin: GitPin, branch: string): Promise<void> {
  await git(pin, ["push", "-u", "origin", branch], { stdio: "inherit" });
}

export interface GitOperations {
  isRepositoryClean(pin: GitPin): Promise<boolean>;
  fetchBaseBranch(pin: GitPin, baseBranch: string): Promise<void>;
  changedFilesBetween(pin: GitPin, fromRef: string, toRef?: string): Promise<string[]>;
  workingTreeFiles(pin: GitPin): Promise<string[]>;
  headSha(pin: GitPin): Promise<string>;
  parentSha(pin: GitPin, commit?: string): Promise<string | null>;
  fileAtCommit(pin: GitPin, commit: string, path: string): Promise<string>;
  commitAll(pin: GitPin, message: string): Promise<string>;
  pushBranch(pin: GitPin, branch: string): Promise<void>;
}

export const productionGitOperations: GitOperations = {
  isRepositoryClean,
  fetchBaseBranch,
  changedFilesBetween,
  workingTreeFiles,
  headSha,
  parentSha,
  fileAtCommit,
  commitAll,
  pushBranch
};
