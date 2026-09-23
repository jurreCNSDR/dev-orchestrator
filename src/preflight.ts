import { runBoundedCommand } from "./command-runner.js";
import { assertRunning } from "./execution-scope.js";
import type { OrchestratorConfig } from "./config.js";
import type { GitHubIssue, GitHubPort } from "./github.js";
import type { GitPin } from "./git-env.js";
import type { GitOperations } from "./git.js";
import type { IssueExecutionPolicy } from "./types.js";

export interface PreflightResult {
  passed: boolean;
  blockers: string[];
  evidence: string[];
}

export async function runPreflight(input: {
  config: OrchestratorConfig;
  github: GitHubPort;
  issue: GitHubIssue;
  policy: IssueExecutionPolicy;
  /** Validated base-repository pin: preflight reads must target it. */
  pin: GitPin;
  git: Pick<GitOperations, "isRepositoryClean">;
}): Promise<PreflightResult> {
  const blockers: string[] = [];
  const evidence: string[] = [];

  if (input.issue.state !== "open") {
    blockers.push(`Issue #${input.issue.number} is ${input.issue.state}, not open.`);
  }

  if (!(await input.git.isRepositoryClean(input.pin))) {
    blockers.push("Target repository has uncommitted changes.");
  } else {
    evidence.push("Target repository working tree is clean.");
  }

  for (const dependency of [...new Set(input.policy.dependencies)]) {
    try {
      const issue = await input.github.getIssue(dependency);
      if (issue.state !== "closed") blockers.push(`Dependency #${dependency} is still ${issue.state}.`);
      else evidence.push(`Dependency #${dependency} is closed.`);
    } catch (error) {
      assertRunning();
      blockers.push(`Could not check dependency #${dependency}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  try {
    const existingPr = await input.github.findOpenPullRequestForIssue(input.issue.number);
    if (existingPr) {
      blockers.push(`An open PR already appears to handle #${input.issue.number}: ${existingPr.url}`);
    }
  } catch (error) {
    assertRunning();
    // A bounded-lookup truncation or an exhausted API retry budget blocks
    // cleanly (visible in status) instead of failing the run: the duplicate-PR
    // question is unanswered, so implementation must not proceed.
    blockers.push(`Could not reconcile open pull requests for #${input.issue.number}: ${error instanceof Error ? error.message : String(error)}`);
  }

  for (const variable of input.config.preflight.requiredEnv) {
    if (!process.env[variable]) blockers.push(`Required environment variable ${variable} is missing.`);
  }

  for (const command of input.config.preflight.commands) {
    const result = await runBoundedCommand(command, input.config.repositoryPath, input.config.commandLimits ?? { timeoutMs: 120_000, maxOutputBytes: 256 * 1024 });
    const label = Array.isArray(command) ? command.join(" ") : command;
    if (result.passed) evidence.push(`${label}: ${(result.output || "passed").trim().split(/\r?\n/)[0]}`);
    else blockers.push(`${label}: ${result.failure ?? "failed"}${result.truncated ? " (output truncated)" : ""}: ${result.output}`);
  }

  if (input.policy.requirements.productionCredentialsRequired) {
    blockers.push(
      "Workflow requirements declare production credentials are required. V1 never grants production credentials autonomously; owner action is required."
    );
  }

  return { passed: blockers.length === 0, blockers, evidence };
}
