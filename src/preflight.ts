import { hasBacklogRow } from "./backlog.js";
import { findPublicHistoryViolation } from "./public-history.js";
import { runBoundedCommand } from "./command-runner.js";
import { assertRunning } from "./execution-scope.js";
import { isValidDecisionOwnerLogin, resolveDecisionOwner } from "./config.js";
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
  git: Pick<GitOperations, "isRepositoryClean" | "fetchBaseBranch" | "fileAtCommit">;
}): Promise<PreflightResult> {
  const blockers: string[] = [];
  const evidence: string[] = [];

  if (input.issue.state !== "open") {
    blockers.push(`Issue #${input.issue.number} is ${input.issue.state}, not open.`);
  }

  // Authoritative owner-decision account (issue #30). An organisation name
  // can never match a human `/decision` reply, so a run without an explicit
  // decider would deadlock at its first owner gate. Fail closed here.
  const explicitDecider = input.config.decisionOwner?.trim() || undefined;
  if (explicitDecider !== undefined && !isValidDecisionOwnerLogin(explicitDecider)) {
    blockers.push(`Configured decisionOwner "${input.config.decisionOwner}" is not a valid GitHub login. Set decisionOwner to the authoritative human login (for example decisionOwner: your-github-username) in workflow.yml.`);
  } else {
    const decider = resolveDecisionOwner(input.config);
    if (!decider || !isValidDecisionOwnerLogin(decider)) {
      blockers.push(`Owner-decision account cannot be established for ${input.config.repository}. Set decisionOwner to the authoritative human login (for example decisionOwner: your-github-username) in workflow.yml instead of allowing a run that would deadlock at its first owner gate.`);
    } else if (explicitDecider) {
      evidence.push(`Owner-decision account: @${decider} (configured decisionOwner).`);
    } else {
      try {
        const ownerType = await input.github.getRepositoryOwnerType();
        if (ownerType === "Organization") {
          blockers.push(`Target repository ${input.config.repository} is organisation-owned, so the repository owner segment "@${decider}" can never match a human "/decision" reply. Set decisionOwner to the authoritative human login (for example decisionOwner: your-github-username) in workflow.yml before running.`);
        } else if (ownerType === "User") {
          evidence.push(`Owner-decision account: @${decider} (repository owner).`);
        } else {
          blockers.push(`Owner-decision account cannot be established for ${input.config.repository} (repository owner type is unknown). Set decisionOwner to the authoritative human login (for example decisionOwner: your-github-username) in workflow.yml.`);
        }
      } catch (error) {
        assertRunning();
        blockers.push(`Could not establish the owner-decision account for ${input.config.repository}: ${error instanceof Error ? error.message : String(error)} Set decisionOwner explicitly or retry once GitHub is reachable.`);
      }
    }
  }

  try {
    await input.git.fetchBaseBranch(input.pin, input.config.baseBranch);
    // Worktree creation checks out origin/<baseBranch>, not the (potentially
    // ahead) local checkout. Check the same repository content finalization
    // will inherit; no local/remote divergence may bless a missing row.
    const backlog = await input.git.fileAtCommit(input.pin, `origin/${input.config.baseBranch}`, input.config.backlogPath);
    if (!hasBacklogRow(backlog, input.issue.number)) {
      blockers.push(`Backlog row for #${input.issue.number} not found in ${input.config.backlogPath} at origin/${input.config.baseBranch}. Add "- [ ] #${input.issue.number} — ..." to the base branch and push it before running.`);
    }
  } catch (error) {
    assertRunning();
    blockers.push(`Could not read configured backlog ${input.config.backlogPath} at origin/${input.config.baseBranch} to check for "- [ ] #${input.issue.number} — ...": ${error instanceof Error ? error.message : String(error)}`);
  }

  const violation = findPublicHistoryViolation(input.issue.title);
  if (violation) {
    const phrase = Array.from(violation.match.replace(/\s+/g, " ")).slice(0, 200).join("");
    blockers.push(`Issue title contains forbidden internal attribution ("${phrase}", ${violation.label}). Rename the issue in product/implementation terms.`);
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
    const bound = input.config.commandLimits?.maxOutputBytes ?? 1024 * 1024;
    const result = await runBoundedCommand(command, input.config.repositoryPath, input.config.commandLimits ?? { timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 });
    const label = Array.isArray(command) ? command.join(" ") : command;
    if (result.passed) evidence.push(`${label}: ${(result.output || "passed").trim().split(/\r?\n/)[0]}`);
    else if (result.failure === "output-limit") blockers.push(`${label}: output-limit (bound ${bound} bytes): command output exceeded commandLimits.maxOutputBytes. Raise commandLimits.maxOutputBytes in workflow.yml to allow larger output: ${result.output}`);
    else blockers.push(`${label}: ${result.failure ?? "failed"}${result.truncated ? " (output truncated)" : ""}: ${result.output}`);
  }

  if (input.policy.requirements.productionCredentialsRequired) {
    blockers.push(
      "Workflow requirements declare production credentials are required. V1 never grants production credentials autonomously; owner action is required."
    );
  }

  return { passed: blockers.length === 0, blockers, evidence };
}
