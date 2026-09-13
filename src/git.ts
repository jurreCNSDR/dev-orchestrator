import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { runProcess as execa } from "./process.js";
import { assertRunning } from "./execution-scope.js";

export async function isRepositoryClean(repositoryPath: string): Promise<boolean> {
  const { stdout } = await execa("git", ["status", "--porcelain"], { cwd: repositoryPath });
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
  await execa("git", ["fetch", "origin", input.baseBranch], { cwd: input.repositoryPath, stdio: "inherit" });
  assertRunning();
  await mkdir(dirname(resolve(input.worktreePath)), { recursive: true });
  await execa(
    "git",
    ["worktree", "add", "-b", input.branch, input.worktreePath, `origin/${input.baseBranch}`],
    { cwd: input.repositoryPath, stdio: "inherit" }
  );
}

export async function diffAgainstBase(cwd: string, baseBranch: string): Promise<string> {
  const { stdout } = await execa("git", ["diff", `origin/${baseBranch}`], { cwd });
  return stdout;
}

export async function diffBetween(cwd: string, fromRef: string, toRef = "HEAD"): Promise<string> {
  const { stdout } = await execa("git", ["diff", fromRef, toRef], { cwd });
  return stdout;
}

export async function changedFilesBetween(cwd: string, fromRef: string, toRef = "HEAD"): Promise<string[]> {
  const { stdout } = await execa("git", ["diff", "--name-only", fromRef, toRef], { cwd });
  return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export async function headSha(cwd: string): Promise<string> {
  const { stdout } = await execa("git", ["rev-parse", "HEAD"], { cwd });
  return stdout.trim();
}

export async function parentSha(cwd: string, commit = "HEAD"): Promise<string | null> {
  const { stdout } = await execa("git", ["rev-parse", `${commit}^`], { cwd, reject: false });
  return stdout.trim() || null;
}

export async function workingTreeFiles(cwd: string): Promise<string[]> {
  const { stdout } = await execa("git", ["status", "--porcelain", "--untracked-files=all"], { cwd });
  return stdout.split(/\r?\n/).map((line) => line.slice(3).trim()).filter(Boolean);
}

export async function fileAtCommit(cwd: string, commit: string, path: string): Promise<string> {
  const { stdout } = await execa("git", ["show", `${commit}:${path}`], { cwd });
  return stdout;
}

export async function commitAll(cwd: string, message: string): Promise<string> {
  await execa("git", ["add", "-A"], { cwd, stdio: "inherit" });
  const { stdout } = await execa("git", ["status", "--porcelain"], { cwd });
  if (!stdout.trim()) throw new Error("No changes to commit.");
  await execa("git", ["commit", "-m", message], { cwd, stdio: "inherit" });
  return headSha(cwd);
}

export async function pushBranch(cwd: string, branch: string): Promise<void> {
  await execa("git", ["push", "-u", "origin", branch], { cwd, stdio: "inherit" });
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
