import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import {
  DEFAULT_PAYLOAD_LIMITS,
  boundDiff,
  boundIssueContract,
  boundPublicHistory,
  boundStatusOutput,
  boundText,
  checkPromptBudget,
  diffPayloadBlockReason,
  harnessPayloadBlockReason,
  issuePayloadBlockReason,
  makeSyntheticText,
  resolvePayloadLimits,
  utf8Bytes,
} from "../src/payloads.js";
import { formatRunStatus } from "../src/status.js";
import { buildPullRequestBody } from "../src/finalize.js";
import { planPrompt, reviewPrompt } from "../src/prompts.js";
import { compileIssueExecutionPolicy } from "../src/workflow-requirements.js";
import { WorkflowRunner } from "../src/runner.js";
import { StateStore } from "../src/state.js";
import type { OrchestratorConfig } from "../src/config.js";
import type { GitHubIssue, GitHubPort } from "../src/github.js";
import type { ExecutionResult, PlanResult, ReviewResult, RunState } from "../src/types.js";

const TEN_KB = 10 * 1024;
const ONE_MB = 1024 * 1024;
const TEN_MB = 10 * 1024 * 1024;

function baseState(overrides: Partial<RunState> = {}): RunState {
  return {
    schemaVersion: 1,
    repository: "owner/repo",
    repositoryPath: "/tmp/repo",
    issueNumber: 14,
    issueTitle: "payload bounds",
    state: "BLOCKED",
    branch: "issue/14-payload-bounds",
    policy: compileIssueExecutionPolicy(""),
    reviewCycle: 2,
    verificationRemediationCycle: 1,
    reviews: [],
    specialVerifications: [],
    ownerDecisions: [],
    blockedReason: "payload fixture",
    createdAt: "2026-09-12T10:00:00.000Z",
    updatedAt: "2026-09-12T10:01:00.000Z",
    ...overrides,
  };
}

describe("payload fixtures", () => {
  it("generates deterministic synthetic inputs near 10KB, 1MB and 10MB", () => {
    for (const target of [TEN_KB, ONE_MB, TEN_MB]) {
      const first = makeSyntheticText(target);
      const second = makeSyntheticText(target);
      expect(first).toBe(second);
      // Byte-accurate for ASCII-heavy fixtures; never exceeds the target.
      expect(utf8Bytes(first)).toBeLessThanOrEqual(target);
      expect(utf8Bytes(first)).toBeGreaterThan(target - 64);
    }
    // UTF-8 boundary safety: emoji sequences are never split.
    const emoji = "😀".repeat(5000);
    const bounded = boundText(emoji, 10_000);
    expect(bounded.truncated).toBe(true);
    expect(() => new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(bounded.text))).not.toThrow();
  });
});

describe("bounded text", () => {
  it("passes small inputs through unchanged", () => {
    const small = makeSyntheticText(TEN_KB);
    const result = boundText(small, DEFAULT_PAYLOAD_LIMITS.promptBytes);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(small);
    expect(result.originalBytes).toBe(result.retainedBytes);
  });

  it("truncates medium and oversized inputs with deterministic markers", () => {
    for (const size of [ONE_MB, TEN_MB]) {
      const input = makeSyntheticText(size);
      const first = boundText(input, DEFAULT_PAYLOAD_LIMITS.promptBytes);
      const second = boundText(input, DEFAULT_PAYLOAD_LIMITS.promptBytes);
      expect(first.truncated).toBe(true);
      expect(first.text).toBe(second.text);
      expect(first.text).toContain("payload truncated by dev-orchestrator");
      expect(first.text).toContain(`original ${first.originalBytes} bytes`);
      expect(utf8Bytes(first.text)).toBeLessThanOrEqual(DEFAULT_PAYLOAD_LIMITS.promptBytes);
      expect(first.retainedBytes).toBeLessThan(first.originalBytes);
    }
  });
});

describe("issue contract bounds", () => {
  const contract = [
    "## Phase",
    "Performance hardening",
    "## Goal",
    "Bound payloads.",
    "## Acceptance criteria",
    "Limits are enforced.",
    "## Workflow requirements",
    "- Normal implementation flow: Yes",
    "## Risk",
    "Normal",
    "## Relevant repo docs",
    "docs/ARCHITECTURE.md",
  ].join("\n");

  it("preserves small contracts without markers", () => {
    const result = boundIssueContract(contract, DEFAULT_PAYLOAD_LIMITS.issueBodyBytes);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(contract);
    expect(result.omittedSections).toEqual([]);
  });

  it("preserves decision-relevant sections first for oversized contracts", () => {
    const padding = makeSyntheticText(ONE_MB, "padding-");
    const oversized = `${contract}\n\n## Appendix\n${padding}`;
    const result = boundIssueContract(oversized, DEFAULT_PAYLOAD_LIMITS.issueBodyBytes);
    expect(result.truncated).toBe(true);
    expect(result.text).toContain("payload truncated by dev-orchestrator");
    expect(result.text).toContain("Workflow requirements");
    expect(result.text).toContain("Acceptance criteria");
    expect(result.preservedSections).toContain("Workflow requirements");
    expect(result.omittedSections.length).toBeGreaterThan(0);
    expect(utf8Bytes(result.text)).toBeLessThanOrEqual(DEFAULT_PAYLOAD_LIMITS.issueBodyBytes + 1024);
  });

  it("fails closed on oversized issue bodies", () => {
    const limits = resolvePayloadLimits();
    expect(issuePayloadBlockReason(contract, limits)).toBeNull();
    const oversized = makeSyntheticText(ONE_MB, "issue-");
    const reason = issuePayloadBlockReason(oversized, limits);
    expect(reason).toContain("exceeds");
    expect(reason).toContain("Narrow the issue scope");
    expect(reason).toContain("No write-capable work was started");
  });
});

describe("diff bounds", () => {
  it("passes small diffs through and blocks oversized diffs without a verdict", () => {
    const limits = resolvePayloadLimits();
    const smallDiff = "diff --git a/a.txt b/a.txt\n+hello\n";
    expect(diffPayloadBlockReason(smallDiff, ["a.txt"], limits)).toBeNull();
    const boundedSmall = boundDiff(smallDiff, ["a.txt"], limits.diffBytes);
    expect(boundedSmall.truncated).toBe(false);

    const largeDiff = makeSyntheticText(ONE_MB, "diff-");
    const files = ["src/runner.ts", "src/prompts.ts"];
    const reason = diffPayloadBlockReason(largeDiff, files, limits);
    expect(reason).toContain("exceeds");
    expect(reason).toContain("src/runner.ts");
    expect(reason).toContain("No review verdict was recorded");

    const bounded = boundDiff(largeDiff, files, limits.diffBytes);
    expect(bounded.truncated).toBe(true);
    expect(bounded.text).toContain("payload truncated by dev-orchestrator");
    expect(bounded.text).toContain("Changed files (2)");
    expect(utf8Bytes(bounded.text)).toBeLessThanOrEqual(limits.diffBytes + 2048);
  });
});

describe("prompt budgets", () => {
  it("enforces the assembled prompt ceiling", () => {
    const limits = resolvePayloadLimits();
    const policy = compileIssueExecutionPolicy("");
    const small = planPrompt({ issueNumber: 14, issueTitle: "t", issueBody: "small", policy });
    expect(checkPromptBudget(small, limits.promptBytes)).toBeNull();

    const oversized = makeSyntheticText(ONE_MB, "prompt-");
    const prompt = reviewPrompt({
      kind: "independent",
      issueNumber: 14,
      issueTitle: "t",
      issueBody: "small",
      policy,
      diff: oversized,
      validation: [],
    });
    const reason = checkPromptBudget(prompt, limits.promptBytes);
    expect(reason).toContain("exceeds");
    expect(reason).toContain("No harness call was made");
  });
});

describe("harness output bounds", () => {
  it("rejects oversized findings, evidence and authority instead of truncating silently", () => {
    const limits = resolvePayloadLimits();
    const big = makeSyntheticText(ONE_MB, "finding-");
    expect(
      harnessPayloadBlockReason({ verdict: "PASS", findings: [{ severity: "DEFECT", title: big, evidence: "e", requirement: "r" }] }, limits),
    ).toContain("No review verdict was accepted");
    expect(
      harnessPayloadBlockReason({ kind: "browser", passed: true, evidence: [big], findings: [] }, limits),
    ).toContain("No verification pass was accepted");
    expect(
      harnessPayloadBlockReason(
        { status: "READY", plan: [big], affectedAreas: [], risks: [], verificationPlan: [] },
        limits,
      ),
    ).toContain("No plan was accepted");
    expect(
      harnessPayloadBlockReason(
        {
          status: "NEEDS_OWNER",
          plan: ["p"],
          affectedAreas: [],
          risks: [],
          verificationPlan: [],
          decision: { category: "scope", question: big, recommendation: "r", durability: "issue-only" },
        },
        limits,
      ),
    ).toContain("No decision was accepted");
  });
});

describe("status and public history bounds", () => {
  it("keeps status bounded across repeated remediation/review cycles", () => {
    const limits = resolvePayloadLimits();
    const sha = "a".repeat(40);
    const reviews = Array.from({ length: 20 }, (_, index) => ({
      kind: "independent" as const,
      commitSha: sha,
      createdAt: "2026-09-12T10:00:00.000Z",
      result: {
        verdict: "FAIL" as const,
        findings: Array.from({ length: 5 }, (_, findingIndex) => ({
          severity: "DEFECT" as const,
          title: `finding ${index}-${findingIndex} ${makeSyntheticText(2000, `f-${index}-${findingIndex}-`)}`,
          evidence: makeSyntheticText(2000, `e-${index}-${findingIndex}-`),
          requirement: "must stay bounded",
        })),
      },
    }));
    const status = formatRunStatus(baseState({ reviews }), limits.statusBytes);
    expect(utf8Bytes(status)).toBeLessThanOrEqual(limits.statusBytes);
    // Recent evidence is kept; omission is explicit rather than silent.
    expect(status).toContain("omitted");
  });

  it("bounds public history without duplicating sensitive evidence", () => {
    const limits = resolvePayloadLimits();
    const secretEvidence = `token ${makeSyntheticText(ONE_MB, "secret-")}`;
    const body = buildPullRequestBody({
      issueNumber: 14,
      execution: { status: "COMPLETED", summary: makeSyntheticText(ONE_MB, "summary-"), validation: [], risks: [] },
      verification: { passed: true, checks: [{ command: "pnpm test", passed: true, output: secretEvidence }] },
      findings: [],
      workflowRequirements: compileIssueExecutionPolicy("").requirements,
    });
    expect(body).not.toContain(secretEvidence.slice(0, 1000));
    expect(utf8Bytes(body)).toBeLessThanOrEqual(20 * 1024);
    const bounded = boundPublicHistory(makeSyntheticText(TEN_MB, "history-"), limits.publicHistoryBytes);
    expect(bounded.truncated).toBe(true);
    expect(bounded.text).toContain("payload truncated by dev-orchestrator");
  });

  it("bounds raw status output with explicit markers", () => {
    const output = boundStatusOutput(makeSyntheticText(TEN_MB, "status-"), DEFAULT_PAYLOAD_LIMITS.statusBytes);
    expect(output.truncated).toBe(true);
    expect(output.text).toContain("payload truncated by dev-orchestrator");
    expect(utf8Bytes(output.text)).toBeLessThanOrEqual(DEFAULT_PAYLOAD_LIMITS.statusBytes);
  });
});

const payloadRoots: string[] = [];
afterEach(async () => {
  await Promise.all(payloadRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("workflow payload gates", () => {
  it("blocks an oversized issue before any harness call", async () => {
    const fixture = await createPayloadFixture({ issueBody: makeSyntheticText(ONE_MB, "issue-") });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness();
    const github = new PayloadFakeGitHub(fixture.issue);
    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runNext();
    const state = await stateStore.load();
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("exceeds");
    expect(state?.blockedReason).toContain("Narrow the issue scope");
    expect(harness.calls).toEqual([]);
    expect(github.createdPullRequests).toHaveLength(0);
  });

  it("blocks an oversized diff before any review verdict", async () => {
    const fixture = await createPayloadFixture({});
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ largeImplementation: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runNext();
    const state = await stateStore.load();
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("exceeds");
    expect(state?.blockedReason).toContain("No review verdict was recorded");
    expect(harness.calls).toContain("implement");
    expect(harness.calls).not.toContain("review");
    expect(github.createdPullRequests).toHaveLength(0);
  });

  it("blocks oversized harness findings instead of accepting them", async () => {
    const fixture = await createPayloadFixture({});
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ oversizedReview: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runNext();
    const state = await stateStore.load();
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("finding budget");
    expect(github.createdPullRequests).toHaveLength(0);
  });
});

class PayloadFakeGitHub implements GitHubPort {
  readonly comments: string[] = [];
  readonly createdPullRequests: Array<{ number: number; url: string }> = [];
  constructor(private readonly issue: GitHubIssue) {}
  async getIssue(): Promise<GitHubIssue> { return this.issue; }
  async comment(_issueNumber: number, body: string): Promise<{ id: number; createdAt: string }> {
    this.comments.push(body);
    return { id: this.comments.length, createdAt: "2026-01-01T00:00:00Z" };
  }
  async latestDecision(): Promise<string | null> { return null; }
  async findOpenPullRequestForIssue(): Promise<{ number: number; url: string } | null> { return null; }
  async createPullRequest(): Promise<{ number: number; url: string }> {
    const pr = { number: 101, url: "https://example.test/pulls/101" };
    this.createdPullRequests.push(pr);
    return pr;
  }
}

class PayloadFakeHarness {
  readonly calls: string[] = [];
  constructor(private readonly options: { largeImplementation?: boolean; oversizedReview?: boolean } = {}) {}
  async refine(): Promise<never> { throw new Error("not used"); }
  async plan(): Promise<PlanResult> {
    this.calls.push("plan");
    return { status: "READY", plan: ["small plan"], affectedAreas: ["fixture"], risks: [], verificationPlan: [] };
  }
  async implement(cwd: string): Promise<ExecutionResult> {
    this.calls.push("implement");
    const content = this.options.largeImplementation ? makeSyntheticText(ONE_MB, "large-diff-") : "implemented\n";
    await writeFile(join(cwd, "implementation.txt"), content, "utf8");
    return { status: "COMPLETED", summary: "Implemented the fixture change.", validation: [], risks: [] };
  }
  async review(): Promise<ReviewResult> {
    this.calls.push("review");
    if (this.options.oversizedReview) {
      return {
        verdict: "FAIL",
        findings: [{ severity: "DEFECT", title: makeSyntheticText(ONE_MB, "oversized-finding-"), evidence: "e", requirement: "r" }],
      };
    }
    return { verdict: "PASS", findings: [] };
  }
  async remediate(cwd: string): Promise<ExecutionResult> {
    this.calls.push("remediate");
    await writeFile(join(cwd, "remediation.txt"), "remediated\n", "utf8");
    return { status: "COMPLETED", summary: "Remediated.", validation: [], risks: [] };
  }
  async verify(): Promise<{ kind: "external-service"; passed: boolean; evidence: string[]; findings: [] }> {
    this.calls.push("verify");
    return { kind: "external-service", passed: true, evidence: ["ok"], findings: [] };
  }
}

async function createPayloadFixture(options: { issueBody?: string }): Promise<{ root: string; config: OrchestratorConfig; issue: GitHubIssue }> {
  const root = await mkdtemp(join(tmpdir(), "payload-gate-"));
  payloadRoots.push(root);
  const repositoryPath = join(root, "repo");
  const remotePath = join(root, "origin.git");
  await mkdir(repositoryPath, { recursive: true });
  await execa("git", ["init", "--bare", remotePath], { cwd: root });
  await execa("git", ["init", "-b", "main"], { cwd: repositoryPath });
  await execa("git", ["config", "user.email", "payload@example.test"], { cwd: repositoryPath });
  await execa("git", ["config", "user.name", "Payload Test"], { cwd: repositoryPath });
  await mkdir(join(repositoryPath, "docs"), { recursive: true });
  await writeFile(join(repositoryPath, "docs", "BACKLOG.md"), "# Backlog\n\n- [ ] #42 — Payload fixture\n", "utf8");
  await writeFile(join(repositoryPath, "docs", "CHANGELOG.md"), "# Changelog\n\n## Unreleased\n", "utf8");
  await writeFile(join(repositoryPath, "README.md"), "Payload fixture\n", "utf8");
  await execa("git", ["add", "-A"], { cwd: repositoryPath });
  await execa("git", ["commit", "-m", "fixture"], { cwd: repositoryPath });
  await execa("git", ["remote", "add", "origin", remotePath], { cwd: repositoryPath });
  await execa("git", ["push", "-u", "origin", "main"], { cwd: repositoryPath });
  const issue: GitHubIssue = { number: 42, title: "Payload fixture", body: options.issueBody ?? "", state: "open" };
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
