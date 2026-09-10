import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { execa } from "execa";

export async function ensureCleanRepository(repositoryPath: string): Promise<void> {
  const { stdout } = await execa("git", ["status", "--porcelain"], { cwd: repositoryPath });
  if (stdout.trim()) throw new Error("Target repository has uncommitted changes.");
}

export async function createIssueWorktree(input: {
  repositoryPath: string;
  baseBranch: string;
  branch: string;
  worktreePath: string;
}): Promise<void> {
  await ensureCleanRepository(input.repositoryPath);
  await execa("git", ["fetch", "origin", input.baseBranch], { cwd: input.repositoryPath, stdio: "inherit" });
  await execa("git", ["checkout", input.baseBranch], { cwd: input.repositoryPath, stdio: "inherit" });
  await execa("git", ["pull", "--ff-only", "origin", input.baseBranch], { cwd: input.repositoryPath, stdio: "inherit" });
  await mkdir(dirname(resolve(input.worktreePath)), { recursive: true });
  await execa("git", ["worktree", "add", "-b", input.branch, input.worktreePath, input.baseBranch], {
    cwd: input.repositoryPath,
    stdio: "inherit"
  });
}

export async function diffAgainstBase(cwd: string, baseBranch: string): Promise<string> {
  const { stdout } = await execa("git", ["diff", `${baseBranch}...HEAD`], { cwd });
  return stdout;
}

export async function pushBranch(cwd: string, branch: string): Promise<void> {
  await execa("git", ["push", "-u", "origin", branch], { cwd, stdio: "inherit" });
}
