#!/usr/bin/env tsx
/**
 * Repeatable payload-bounds benchmark (#14).
 *
 * Three sections, all with deterministic synthetic fixtures and no network,
 * model or GitHub calls:
 *
 * A. Admission/bounding through the production functions on full-size inputs
 *    (~10KB, ~1MB, ~10MB): issue admission, issue bounding, diff admission,
 *    diff bounding, prompt assembly and prompt-budget enforcement.
 * B. Durable state save AND load at representative durable sizes (small,
 *    medium ~256KB, large near the 1MiB state ceiling) plus oversized-save
 *    rejection timing.
 * C. Workflow stages through the production `WorkflowRunner` with fake
 *    GitHub/harness dependencies on real temporary Git fixtures: a clean
 *    single-review run, a review+remediation-cycle run, an oversized-issue
 *    rejection and an oversized-diff rejection. The harness call sequence
 *    shows which stages each run traversed.
 *
 * Run: `pnpm bench:payloads`
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { planPrompt, remediationPrompt, reviewPrompt, specialVerificationPrompt } from "../src/prompts.js";
import { buildPullRequestBody } from "../src/finalize.js";
import { formatRunStatus } from "../src/status.js";
import { StateStore } from "../src/state.js";
import { WorkflowRunner } from "../src/runner.js";
import { compileIssueExecutionPolicy } from "../src/workflow-requirements.js";
import {
  boundDiff,
  boundIssueContract,
  checkPromptBudget,
  diffPayloadBlockReason,
  harnessPayloadBlockReason,
  issuePayloadBlockReason,
  makeSyntheticText,
  resolvePayloadLimits,
  utf8Bytes,
} from "../src/payloads.js";
import type { OrchestratorConfig } from "../src/config.js";
import type { GitHubIssue, GitHubPort, RepositoryOwnerType } from "../src/github.js";
import type { ExecutionResult, PlanResult, ReviewResult, RunState, SpecialVerificationResult } from "../src/types.js";

const SIZES = [
  { label: "10KB", bytes: 10 * 1024 },
  { label: "1MB", bytes: 1024 * 1024 },
  { label: "10MB", bytes: 10 * 1024 * 1024 },
] as const;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

async function time<T>(iterations: number, work: () => T | Promise<T>): Promise<{ medianMs: number; result: Awaited<T> }> {
  const samples: number[] = [];
  let result!: Awaited<T>;
  for (let index = 0; index < iterations; index++) {
    const start = performance.now();
    result = await work();
    samples.push(performance.now() - start);
  }
  return { medianMs: median(samples), result };
}

function iterationsFor(bytes: number): number {
  if (bytes >= 10 * 1024 * 1024) return 2;
  if (bytes >= 1024 * 1024) return 3;
  return 5;
}

function baseState(): RunState {
  return {
    schemaVersion: 1,
    repository: "owner/repo",
    repositoryPath: "/tmp/repo",
    issueNumber: 14,
    issueTitle: "payload benchmark",
    state: "REVIEWING",
    branch: "issue/14-bench",
    policy: compileIssueExecutionPolicy(""),
    reviewCycle: 1,
    verificationRemediationCycle: 1,
    reviews: [],
    specialVerifications: [],
    ownerDecisions: [],
    createdAt: "2026-09-12T10:00:00.000Z",
    updatedAt: "2026-09-12T10:01:00.000Z",
  };
}

async function sectionA(): Promise<Array<Record<string, string>>> {
  const limits = resolvePayloadLimits();
  const policy = compileIssueExecutionPolicy("");
  const rows: Array<Record<string, string>> = [];
  for (const { label, bytes } of SIZES) {
    const iterations = iterationsFor(bytes);
    const issueBody =
      `## Phase\nBench ${label}.\n\n## Goal\nBounded.\n\n## Acceptance criteria\nEnforced.\n\n` +
      `## Workflow requirements\n- Normal implementation flow: Yes\n\n## Risk\nNormal\n\n## Appendix\n${makeSyntheticText(bytes, `bench-${label}-`)}`;
    const diff = makeSyntheticText(bytes, `diff-${label}-`);
    const changedFiles = ["src/runner.ts", "src/prompts.ts", "src/state.ts"];

    const admitIssue = await time(iterations, () => issuePayloadBlockReason(issueBody, limits));
    const boundIssue = await time(iterations, () => boundIssueContract(issueBody, limits.issueBodyBytes));
    const admitDiff = await time(iterations, () => diffPayloadBlockReason(diff, changedFiles, limits));
    const boundD = await time(iterations, () => boundDiff(diff, changedFiles, limits.diffBytes));
    // Production prompt paths use the full bodies; admission blocks the
    // oversized cases before any harness call, which is what is measured.
    const planBuilt = await time(iterations, () => planPrompt({ issueNumber: 14, issueTitle: "bench", issueBody, policy }));
    const budgetPlan = await time(iterations, () => checkPromptBudget(planBuilt.result, limits.promptBytes));
    const reviewBuilt = await time(iterations, () =>
      reviewPrompt({ kind: "independent", issueNumber: 14, issueTitle: "bench", issueBody, policy, diff, validation: ["pnpm test: passed"] }),
    );
    const budgetReview = await time(iterations, () => checkPromptBudget(reviewBuilt.result, limits.promptBytes));
    const remediateBuilt = await time(2, () =>
      remediationPrompt({
        issueNumber: 14, issueTitle: "bench", issueBody: issueBody.slice(0, 32_768), policy,
        ownerDecisions: [], findings: [{ severity: "DEFECT", title: "t", evidence: "e", requirement: "r" }],
      }),
    );
    const specialBuilt = await time(2, () =>
      specialVerificationPrompt({ kind: "browser", issueNumber: 14, issueTitle: "bench", issueBody: issueBody.slice(0, 32_768), policy, plannedVerification: [] }),
    );
    void remediateBuilt;
    void specialBuilt;
    rows.push({
      input: label,
      inputBytes: String(utf8Bytes(issueBody)),
      admitIssueMs: admitIssue.medianMs.toFixed(2),
      boundIssueMs: boundIssue.medianMs.toFixed(2),
      admitDiffMs: admitDiff.medianMs.toFixed(2),
      boundDiffMs: boundD.medianMs.toFixed(2),
      planPromptMs: planBuilt.medianMs.toFixed(2),
      planBudget: admitIssue.result === null && budgetPlan.result === null ? "pass" : "blocked",
      reviewPromptMs: reviewBuilt.medianMs.toFixed(2),
      reviewBudget: budgetReview.result === null ? "pass" : "blocked",
      issueTruncated: String(boundIssue.result.truncated),
      diffTruncated: String(boundD.result.truncated),
    });
  }
  return rows;
}

function stateAtChecks(checkCount: number, outputBytes: number): RunState {
  return {
    ...baseState(),
    plan: { status: "READY", plan: [makeSyntheticText(2000, "plan-")], affectedAreas: ["bench"], risks: [], verificationPlan: [] },
    execution: { status: "COMPLETED", summary: makeSyntheticText(2000, "exec-"), validation: [], risks: [] },
    verification: {
      passed: false,
      checks: Array.from({ length: checkCount }, (_, index) => ({
        command: `pnpm check-${index}`,
        passed: false,
        output: makeSyntheticText(outputBytes, `out-${index}-`),
        failure: "nonzero-exit" as const,
      })),
    },
  };
}

async function sectionB(): Promise<Array<Record<string, string>>> {
  const limits = resolvePayloadLimits();
  const rows: Array<Record<string, string>> = [];
  const cases = [
    { label: "small", state: baseState() },
    { label: "medium", state: stateAtChecks(25, 8 * 1024) },
    { label: "large", state: stateAtChecks(90, 8 * 1024) },
  ];
  for (const { label, state } of cases) {
    const root = await mkdtemp(join(tmpdir(), "bench-payload-"));
    try {
      const store = new StateStore(join(root, "run.json"));
      const saved = await time(3, () => store.save(state));
      const loaded = await time(5, () => store.load());
      const statusTimed = await time(5, () => formatRunStatus(loaded.result!, limits.statusBytes));
      const prTimed = await time(5, () =>
        buildPullRequestBody({
          issueNumber: 14,
          execution: state.execution ?? { status: "COMPLETED", summary: "bench", validation: [], risks: [] },
          verification: { passed: true, checks: [] },
          findings: [],
          workflowRequirements: state.policy.requirements,
        }),
      );
      rows.push({
        durable: label,
        stateBytes: String(utf8Bytes(JSON.stringify(state))),
        saveMs: saved.medianMs.toFixed(2),
        loadMs: loaded.medianMs.toFixed(2),
        statusMs: statusTimed.medianMs.toFixed(2),
        statusBytes: String(utf8Bytes(statusTimed.result)),
        prMs: prTimed.medianMs.toFixed(2),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  // Oversized-evidence rejection timing: a 64KB plan entry must be rejected
  // by the harness validator (aligned with the durable string ceiling)
  // instead of persisting a shortened copy that later stages would trust.
  {
    const oversizedPlan = { status: "READY" as const, plan: [makeSyntheticText(64 * 1024, "oversized-")], affectedAreas: [], risks: [], verificationPlan: [] };
    const start = performance.now();
    const reason = harnessPayloadBlockReason(oversizedPlan, resolvePayloadLimits());
    rows.push({ durable: "oversized-reject", stateBytes: "65536+", saveMs: (performance.now() - start).toFixed(2), loadMs: "n/a", statusMs: "n/a", statusBytes: "n/a", prMs: "n/a", rejected: String(reason !== null) });
  }
  return rows;
}

class BenchGitHub implements GitHubPort {
  readonly comments: string[] = [];
  readonly createdPullRequests: Array<{ number: number; url: string }> = [];
  constructor(private readonly issue: GitHubIssue) {}
  async getIssue(): Promise<GitHubIssue> { return this.issue; }
  async comment(_issueNumber: number, body: string): Promise<{ id: number; createdAt: string }> {
    this.comments.push(body);
    return { id: this.comments.length, createdAt: "2026-01-01T00:00:00Z" };
  }
  async latestDecision(): Promise<string | null> { return null; }
  async inspectDecision(): Promise<{ answer: null; nearMiss: null }> { return { answer: null, nearMiss: null }; }
  async getRepositoryOwnerType(): Promise<RepositoryOwnerType> { return "User"; }
  async findOpenPullRequestForIssue(): Promise<{ number: number; url: string } | null> { return null; }
  async createPullRequest(): Promise<{ number: number; url: string }> {
    const pr = { number: 101, url: "https://example.test/pulls/101" };
    this.createdPullRequests.push(pr);
    return pr;
  }
}

class BenchHarness {
  readonly calls: string[] = [];
  private reviews = 0;
  constructor(private readonly mode: "clean" | "remediation" | "large-implementation" = "clean") {}
  async refine(): Promise<never> { throw new Error("not used"); }
  async plan(): Promise<PlanResult> {
    this.calls.push("plan");
    return { status: "READY", plan: ["bench plan"], affectedAreas: ["bench"], risks: [], verificationPlan: [] };
  }
  async implement(cwd: string): Promise<ExecutionResult> {
    this.calls.push("implement");
    const content = this.mode === "large-implementation" ? makeSyntheticText(1024 * 1024, "bench-large-") : "bench implemented\n";
    await writeFile(join(cwd, "implementation.txt"), content, "utf8");
    return { status: "COMPLETED", summary: "Bench implementation.", validation: [], risks: [] };
  }
  async review(): Promise<ReviewResult> {
    this.calls.push("review");
    this.reviews += 1;
    if (this.mode === "remediation" && this.reviews === 1) {
      return { verdict: "FAIL", findings: [{ severity: "DEFECT", title: "Bench defect", evidence: "synthetic", requirement: "bench" }] };
    }
    return { verdict: "PASS", findings: [] };
  }
  async remediate(cwd: string): Promise<ExecutionResult> {
    this.calls.push("remediate");
    await writeFile(join(cwd, "remediation.txt"), "bench remediated\n", "utf8");
    return { status: "COMPLETED", summary: "Bench remediation.", validation: [], risks: [] };
  }
  async verify(): Promise<SpecialVerificationResult> {
    this.calls.push("verify");
    return { kind: "external-service", passed: true, evidence: ["bench"], findings: [] };
  }
}

async function benchFixture(issueBody: string): Promise<{ root: string; config: OrchestratorConfig; issue: GitHubIssue }> {
  const root = await mkdtemp(join(tmpdir(), "bench-workflow-"));
  const repositoryPath = join(root, "repo");
  const remotePath = join(root, "origin.git");
  await mkdir(repositoryPath, { recursive: true });
  await execa("git", ["init", "--bare", remotePath], { cwd: root });
  await execa("git", ["init", "-b", "main"], { cwd: repositoryPath });
  await execa("git", ["config", "user.email", "bench@example.test"], { cwd: repositoryPath });
  await execa("git", ["config", "user.name", "Bench"], { cwd: repositoryPath });
  await mkdir(join(repositoryPath, "docs"), { recursive: true });
  await writeFile(join(repositoryPath, "docs", "BACKLOG.md"), "# Backlog\n\n- [ ] #42 — Bench fixture\n", "utf8");
  await writeFile(join(repositoryPath, "docs", "CHANGELOG.md"), "# Changelog\n\n## Unreleased\n", "utf8");
  await writeFile(join(repositoryPath, "README.md"), "Bench fixture\n", "utf8");
  await execa("git", ["add", "-A"], { cwd: repositoryPath });
  await execa("git", ["commit", "-m", "bench fixture"], { cwd: repositoryPath });
  await execa("git", ["remote", "add", "origin", remotePath], { cwd: repositoryPath });
  await execa("git", ["push", "-u", "origin", "main"], { cwd: repositoryPath });
  const issue: GitHubIssue = { number: 42, title: "Bench fixture", body: issueBody, state: "open" };
  return {
    root,
    issue,
    config: {
      repository: "example/repository",
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: ["node -e \"process.exit(0)\""],
      preflight: { requiredEnv: [], commands: ["node --version"] },
      modelPolicy: {},
    },
  };
}

async function sectionC(): Promise<Array<Record<string, string>>> {
  const rows: Array<Record<string, string>> = [];
  const cases = [
    { label: "single-review", issueBody: "", mode: "clean" as const },
    { label: "review+remediation", issueBody: "", mode: "remediation" as const },
    { label: "oversized-issue-reject", issueBody: makeSyntheticText(1024 * 1024, "bench-issue-"), mode: "clean" as const },
    { label: "oversized-diff-reject", issueBody: "", mode: "large-implementation" as const },
  ];
  for (const { label, issueBody, mode } of cases) {
    const fixture = await benchFixture(issueBody);
    try {
      const harness = new BenchHarness(mode);
      const github = new BenchGitHub(fixture.issue);
      const store = new StateStore(join(fixture.root, "state", "run.json"));
      const start = performance.now();
      await new WorkflowRunner(fixture.config, { github, harness, stateStore: store }).runNext();
      const elapsed = performance.now() - start;
      const final = await store.load();
      rows.push({
        workflow: label,
        runMs: elapsed.toFixed(0),
        stages: harness.calls.join("→") || "(no harness calls)",
        finalState: final?.state ?? "unknown",
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  }
  return rows;
}

async function main(): Promise<void> {
  const limits = resolvePayloadLimits();
  console.log("A. admission/bounding through production paths (full-size inputs)");
  console.table(await sectionA());
  console.log("B. durable state save AND load at representative durable sizes");
  console.table(await sectionB());
  console.log("C. workflow stages through WorkflowRunner with fake dependencies");
  console.table(await sectionC());
  console.log(`limits: ${JSON.stringify(limits)}`);
}

await main();
