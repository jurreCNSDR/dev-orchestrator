import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { OrchestratorConfig } from "./config.js";
import { getNextBacklogItem } from "./backlog.js";
import { GitHubClient, type GitHubIssue } from "./github.js";
import { CodexCliHarness, type CodingHarness } from "./harness.js";
import { StateStore } from "./state.js";
import { commitAll, createIssueWorktree, diffAgainstBase, pushBranch } from "./git.js";
import { runVerification, type VerificationResult } from "./verify.js";
import { implementPrompt, planPrompt, remediationPrompt, reviewPrompt } from "./prompts.js";
import { buildPullRequestBody, insertChangelogEntry, markBacklogComplete } from "./finalize.js";
import type { ReviewFinding, RunState } from "./types.js";

export interface RunnerOptions {
  watch?: boolean;
  pollSeconds?: number;
}

export class WorkflowRunner {
  private readonly github: GitHubClient;
  private readonly harness: CodingHarness;
  private readonly stateStore: StateStore;

  constructor(
    private readonly config: OrchestratorConfig,
    dependencies?: {
      github?: GitHubClient;
      harness?: CodingHarness;
      stateStore?: StateStore;
    }
  ) {
    this.github = dependencies?.github ?? new GitHubClient(config.repository);
    this.harness = dependencies?.harness ?? new CodexCliHarness();
    this.stateStore = dependencies?.stateStore ?? new StateStore();
  }

  async runNext(options: RunnerOptions = {}): Promise<void> {
    const existing = await this.stateStore.load();
    if (existing && !isTerminal(existing.state)) {
      throw new Error(`Active run already exists for #${existing.issueNumber} (${existing.state}). Use resume.`);
    }

    const item = await getNextBacklogItem(this.config.repositoryPath, this.config.backlogPath);
    const issue = await this.github.getIssue(item.issueNumber);
    if (issue.state !== "open") {
      throw new Error(`Backlog points to #${issue.number}, but that issue is ${issue.state}. Reconcile the backlog first.`);
    }

    const now = new Date().toISOString();
    let state: RunState = {
      repository: this.config.repository,
      repositoryPath: this.config.repositoryPath,
      issueNumber: issue.number,
      issueTitle: issue.title,
      state: "PLANNING",
      branch: branchName(issue.number, issue.title),
      reviewCycle: 0,
      createdAt: now,
      updatedAt: now
    };
    await this.stateStore.save(state);

    const plan = await this.harness.plan(
      this.config.repositoryPath,
      planPrompt(issue.number, issue.title, issue.body)
    );

    if (plan.status === "NEEDS_OWNER") {
      const decision = plan.decision!;
      state = await this.stateStore.transition(state, "WAITING_FOR_OWNER");
      await this.github.comment(
        issue.number,
        [
          "## Owner decision required",
          "",
          `**Category:** ${decision.category}`,
          "",
          decision.question,
          "",
          `**Recommended:** ${decision.recommendation}`,
          decision.options?.length ? `\n**Options:**\n${decision.options.map((option) => `- ${option}`).join("\n")}` : "",
          "",
          "Reply from GitHub with `/decision <your answer>` to continue the workflow."
        ].filter(Boolean).join("\n")
      );

      if (!options.watch) {
        console.log(`Waiting for owner input on issue #${issue.number}. Reply on GitHub, then run resume.`);
        return;
      }

      const ownerDecision = await this.waitForDecision(state, options.pollSeconds ?? 30);
      state = { ...state, ownerDecision, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
    }

    await this.executeFromImplementation(state, issue);
  }

  async resume(options: RunnerOptions = {}): Promise<void> {
    let state = await this.stateStore.load();
    if (!state) throw new Error("No saved workflow run exists.");
    if (isTerminal(state.state)) throw new Error(`Run #${state.issueNumber} is already ${state.state}.`);

    const issue = await this.github.getIssue(state.issueNumber);

    if (state.state === "WAITING_FOR_OWNER") {
      const decision = await this.github.latestDecision(issue.number, state.updatedAt);
      if (!decision) {
        if (!options.watch) throw new Error("No `/decision ...` reply found on the issue yet.");
        const ownerDecision = await this.waitForDecision(state, options.pollSeconds ?? 30);
        state = { ...state, ownerDecision, updatedAt: new Date().toISOString() };
      } else {
        state = { ...state, ownerDecision: decision, updatedAt: new Date().toISOString() };
      }
      await this.stateStore.save(state);
      await this.executeFromImplementation(state, issue);
      return;
    }

    throw new Error(`Automatic resume from ${state.state} is not implemented yet; inspect the run before retrying.`);
  }

  private async executeFromImplementation(state: RunState, issue: GitHubIssue): Promise<void> {
    const worktreePath = state.worktreePath ?? join(
      dirname(this.config.repositoryPath),
      ".dev-orchestrator-worktrees",
      `${basename(this.config.repositoryPath)}-issue-${issue.number}`
    );

    if (!state.worktreePath) {
      await createIssueWorktree({
        repositoryPath: this.config.repositoryPath,
        baseBranch: this.config.baseBranch,
        branch: state.branch,
        worktreePath
      });
      state = { ...state, worktreePath, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
    }

    state = await this.stateStore.transition(state, "IMPLEMENTING");
    let execution = await this.harness.implement(
      worktreePath,
      implementPrompt({
        issueNumber: issue.number,
        issueTitle: issue.title,
        issueBody: issue.body,
        ownerDecision: state.ownerDecision
      })
    );

    state = await this.stateStore.transition(state, "VERIFYING");
    let verification = await runVerification(worktreePath, this.config.validation);
    if (!verification.passed) {
      state = await this.stateStore.transition(state, "FIXING");
      const synthetic = verificationFailures(verification);
      execution = await this.harness.remediate(
        worktreePath,
        remediationPrompt({
          issueNumber: issue.number,
          issueTitle: issue.title,
          issueBody: issue.body,
          findings: synthetic
        })
      );
      verification = await runVerification(worktreePath, this.config.validation);
      if (!verification.passed) {
        await this.block(state, issue, "Configured verification still fails after one remediation attempt.");
        return;
      }
    }

    let finalFindings: ReviewFinding[] = [];
    while (true) {
      state = await this.stateStore.transition(state, "REVIEWING");
      const diff = await diffAgainstBase(worktreePath, this.config.baseBranch);
      const review = await this.harness.review(
        worktreePath,
        reviewPrompt({
          issueNumber: issue.number,
          issueTitle: issue.title,
          issueBody: issue.body,
          diff,
          validation: verification.checks.map((check) => `${check.command}: ${check.passed ? "passed" : "failed"}`)
        })
      );
      finalFindings = review.findings;
      const actionable = review.findings.filter((finding) => finding.severity !== "FOLLOW_UP");

      if (review.verdict === "PASS" && actionable.length === 0) break;
      if (state.reviewCycle >= this.config.maxReviewCycles) {
        await this.block(state, issue, `Independent review still has ${actionable.length} actionable finding(s) after the configured remediation limit.`);
        return;
      }

      state = { ...state, reviewCycle: state.reviewCycle + 1, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
      state = await this.stateStore.transition(state, "FIXING");
      execution = await this.harness.remediate(
        worktreePath,
        remediationPrompt({
          issueNumber: issue.number,
          issueTitle: issue.title,
          issueBody: issue.body,
          findings: actionable
        })
      );
      verification = await runVerification(worktreePath, this.config.validation);
      if (!verification.passed) {
        await this.block(state, issue, "Verification failed after review remediation.");
        return;
      }
    }

    state = await this.stateStore.transition(state, "FINAL_VERIFY");
    verification = await runVerification(worktreePath, this.config.validation);
    if (!verification.passed) {
      await this.block(state, issue, "Final deterministic verification failed.");
      return;
    }

    await markBacklogComplete(worktreePath, this.config.backlogPath, issue.number);
    await insertChangelogEntry({
      repositoryPath: worktreePath,
      changelogPath: "docs/CHANGELOG.md",
      repository: this.config.repository,
      issueNumber: issue.number,
      issueTitle: issue.title,
      execution,
      verification,
      reviewCycle: state.reviewCycle,
      findings: finalFindings
    });

    await commitAll(worktreePath, `Resolve #${issue.number}: ${issue.title}`);
    await pushBranch(worktreePath, state.branch);

    const pr = await this.github.createPullRequest({
      title: issue.title,
      head: state.branch,
      base: this.config.baseBranch,
      body: buildPullRequestBody({
        issueNumber: issue.number,
        execution,
        verification,
        findings: finalFindings
      })
    });

    state = await this.stateStore.transition(state, "READY_TO_MERGE");
    await this.github.comment(
      issue.number,
      `Implementation is complete, configured verification passes, and independent review has no unresolved in-scope defects. PR #${pr.number} is ready for owner review and merge: ${pr.url}`
    );
  }

  private async waitForDecision(state: RunState, pollSeconds: number): Promise<string> {
    console.log(`Waiting for /decision reply on issue #${state.issueNumber}...`);
    while (true) {
      const decision = await this.github.latestDecision(state.issueNumber, state.updatedAt);
      if (decision) return decision;
      await sleep(pollSeconds * 1000);
    }
  }

  private async block(state: RunState, issue: GitHubIssue, reason: string): Promise<void> {
    await this.stateStore.transition(state, "BLOCKED");
    await this.github.comment(issue.number, `## Workflow blocked\n\n${reason}\n\nOwner attention is required before continuing.`);
  }
}

function branchName(issueNumber: number, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `issue/${issueNumber}-${slug}`;
}

function verificationFailures(result: VerificationResult): ReviewFinding[] {
  return result.checks
    .filter((check) => !check.passed)
    .map((check) => ({
      severity: "BLOCKER" as const,
      title: `Verification failed: ${check.command}`,
      evidence: check.output.slice(-4000),
      requirement: "Configured repository verification must pass before review."
    }));
}

function isTerminal(state: RunState["state"]): boolean {
  return ["READY_TO_MERGE", "COMPLETED", "BLOCKED", "FAILED", "CANCELLED"].includes(state);
}
