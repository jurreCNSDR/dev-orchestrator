import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { execa } from "execa";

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
