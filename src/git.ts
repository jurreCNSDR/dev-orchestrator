import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { runProcess as execa } from "./process.js";
import { assertRunning } from "./execution-scope.js";
import { executionGitEnv, worktreePinArgs } from "./git-env.js";

type GitStdio = "inherit" | undefined;

/**
 * Run git with repository selection pinned to `cwd`: the scrubbed
 * environment removes repository-selection override channels and the
 * explicit `--work-tree` option selects the validated worktree even when
 * retained configuration conflicts, so the invocation cannot silently
 * target a different repository than the validated one.
 */
async function git(cwd: string, args: string[], options: { stdio?: GitStdio; reject?: boolean } = {}) {
  return execa("git", [...worktreePinArgs(cwd), ...args], { cwd, env: executionGitEnv(), ...options });
}

export async function isRepositoryClean(repositoryPath: string): Promise<boolean> {
  const { stdout } = await git(repositoryPath, ["status", "--porcelain"]);
  return !stdout.trim();
}

export async function ensureCleanRepository(repositoryPath: string): Promise<void> {
  if (!(await isRepositoryClean(repositoryPath))) {
    throw new Error("Target repository has uncommitted changes.");
  }
}

export async function createIssueWorktree(input: {
  repositoryPath: string;
  baseBranch: string;
  branch: string;
  worktreePath: string;
}): Promise<void> {
  await ensureCleanRepository(input.repositoryPath);
  await git(input.repositoryPath, ["fetch", "origin", input.baseBranch], { stdio: "inherit" });
  assertRunning();
  await mkdir(dirname(resolve(input.worktreePath)), { recursive: true });
  await git(input.repositoryPath, ["worktree", "add", "-b", input.branch, input.worktreePath, `origin/${input.baseBranch}`], {
    stdio: "inherit"
  });
}

export async function diffAgainstBase(cwd: string, baseBranch: string): Promise<string> {
  const { stdout } = await git(cwd, ["diff", `origin/${baseBranch}`]);
  return stdout;
}

export async function diffBetween(cwd: string, fromRef: string, toRef = "HEAD"): Promise<string> {
  const { stdout } = await git(cwd, ["diff", fromRef, toRef]);
  return stdout;
}

export async function changedFilesBetween(cwd: string, fromRef: string, toRef = "HEAD"): Promise<string[]> {
  const { stdout } = await git(cwd, ["diff", "--name-only", fromRef, toRef]);
  return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export async function headSha(cwd: string): Promise<string> {
  const { stdout } = await git(cwd, ["rev-parse", "HEAD"]);
  return stdout.trim();
}

export async function parentSha(cwd: string, commit = "HEAD"): Promise<string | null> {
  const { stdout } = await git(cwd, ["rev-parse", `${commit}^`], { reject: false });
  return stdout.trim() || null;
}

export async function workingTreeFiles(cwd: string): Promise<string[]> {
  const { stdout } = await git(cwd, ["status", "--porcelain", "--untracked-files=all"]);
  return stdout.split(/\r?\n/).map((line) => line.slice(3).trim()).filter(Boolean);
}

export async function fileAtCommit(cwd: string, commit: string, path: string): Promise<string> {
  const { stdout } = await git(cwd, ["show", `${commit}:${path}`]);
  return stdout;
}

export async function commitAll(cwd: string, message: string): Promise<string> {
  await git(cwd, ["add", "-A"], { stdio: "inherit" });
  const { stdout } = await git(cwd, ["status", "--porcelain"]);
  if (!stdout.trim()) throw new Error("No changes to commit.");
  await git(cwd, ["commit", "-m", message], { stdio: "inherit" });
  return headSha(cwd);
}

export async function pushBranch(cwd: string, branch: string): Promise<void> {
  await git(cwd, ["push", "-u", "origin", branch], { stdio: "inherit" });
}

export interface GitOperations {
  isRepositoryClean(cwd: string): Promise<boolean>;
  changedFilesBetween(cwd: string, fromRef: string, toRef?: string): Promise<string[]>;
  workingTreeFiles(cwd: string): Promise<string[]>;
  headSha(cwd: string): Promise<string>;
  parentSha(cwd: string, commit?: string): Promise<string | null>;
  fileAtCommit(cwd: string, commit: string, path: string): Promise<string>;
  commitAll(cwd: string, message: string): Promise<string>;
  pushBranch(cwd: string, branch: string): Promise<void>;
}

export const productionGitOperations: GitOperations = {
  isRepositoryClean,
  changedFilesBetween,
  workingTreeFiles,
  headSha,
  parentSha,
  fileAtCommit,
  commitAll,
  pushBranch
};
