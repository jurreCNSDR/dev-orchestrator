import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import {
  BLOCKER_GITHUB_MAX_BYTES,
  DEFAULT_PAYLOAD_LIMITS,
  HARNESS_OUTPUT_MAX_BYTES,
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
import {
  HarnessOutputMissingError,
  HarnessOutputOverflowError,
  HarnessOutputParseError,
  parseHarnessOutput,
  readHarnessOutput,
  validateStageOutput,
} from "../src/harness.js";
import { loadConfig } from "../src/config.js";
import { formatRunStatus } from "../src/status.js";
import { GITHUB_PR_BODY_MAX_BYTES, buildPullRequestBody } from "../src/finalize.js";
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

  it("holds exact ceilings, including budgets smaller than the marker", () => {
    const input = makeSyntheticText(TEN_KB);
    for (const budget of [0, 1, 10, 45, 46, 100, 1000, TEN_KB, TEN_KB + 1]) {
      const result = boundText(input, budget);
      expect(utf8Bytes(result.text)).toBeLessThanOrEqual(budget);
      expect(result.truncated).toBe(utf8Bytes(input) > budget);
      if (result.truncated && budget > 0) {
        expect(() => new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(result.text))).not.toThrow();
      }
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
    expect(utf8Bytes(result.text)).toBeLessThanOrEqual(DEFAULT_PAYLOAD_LIMITS.issueBodyBytes);
  });

  it("caps crafted headings so metadata cannot exceed the ceiling", () => {
    const evilHeading = `## ${"H".repeat(40_000)}\nBody text.\n\n## Goal\nReal goal.\n\n## Workflow requirements\n- Normal implementation flow: Yes\n`;
    const result = boundIssueContract(evilHeading, DEFAULT_PAYLOAD_LIMITS.issueBodyBytes);
    expect(result.truncated).toBe(true);
    expect(utf8Bytes(result.text)).toBeLessThanOrEqual(DEFAULT_PAYLOAD_LIMITS.issueBodyBytes);
    for (const name of [...result.preservedSections, ...result.omittedSections]) {
      expect(utf8Bytes(name)).toBeLessThanOrEqual(120);
    }
    const limits = resolvePayloadLimits();
    const reason = issuePayloadBlockReason(evilHeading, limits);
    expect(reason).not.toBeNull();
    // The blocker reason itself stays within the external diagnostic bound,
    // so block() never duplicates rejected content into a larger comment.
    expect(utf8Bytes(reason!)).toBeLessThanOrEqual(BLOCKER_GITHUB_MAX_BYTES);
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
    expect(utf8Bytes(bounded.text)).toBeLessThanOrEqual(limits.diffBytes);
  });

  it("caps crafted file lists so diff metadata cannot exceed the ceiling", () => {
    const limits = resolvePayloadLimits();
    const files = Array.from({ length: 200 }, (_, index) => `src/${"p".repeat(500)}-${index}.ts`);
    const largeDiff = makeSyntheticText(ONE_MB, "diff-");
    const bounded = boundDiff(largeDiff, files, limits.diffBytes);
    expect(bounded.truncated).toBe(true);
    expect(utf8Bytes(bounded.text)).toBeLessThanOrEqual(limits.diffBytes);
    expect(bounded.text).toContain("and 180 more");
    const reason = diffPayloadBlockReason(largeDiff, files, limits);
    expect(utf8Bytes(reason!)).toBeLessThanOrEqual(BLOCKER_GITHUB_MAX_BYTES);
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

  it("validates every special-verification finding field, including suggestedFix", () => {
    const limits = resolvePayloadLimits();
    const big = makeSyntheticText(20_000, "fix-");
    expect(
      harnessPayloadBlockReason(
        {
          kind: "browser",
          passed: false,
          evidence: ["ok"],
          findings: [{ severity: "DEFECT", title: "t", evidence: "e", requirement: "r", suggestedFix: big }],
        },
        limits,
      ),
    ).toContain("No verification pass was accepted");
  });

  it("clamps acceptance limits to the durable persistence ceiling", () => {
    const clamped = resolvePayloadLimits({ findingBytes: 32_768, decisionBytes: 32_768 });
    expect(clamped.findingBytes).toBe(16_000);
    expect(clamped.decisionBytes).toBe(16_000);
    // A 20KB entry passes a hypothetical 32KB acceptance but must not reach
    // persistence shortened: with aligned limits it is rejected up front.
    const entry = makeSyntheticText(20_000, "plan-");
    expect(
      harnessPayloadBlockReason(
        { status: "READY", plan: [entry], affectedAreas: [], risks: [], verificationPlan: [] },
        clamped,
      ),
    ).toContain("No plan was accepted");
  });

  it("rejects configured acceptance limits above the durable ceiling", async () => {
    const root = await mkdtemp(join(tmpdir(), "payload-config-"));
    payloadRoots.push(root);
    await writeFile(
      join(root, "workflow.yml"),
      [
        "repository: example/repository",
        `repositoryPath: ${root}`,
        "payloadLimits:",
        "  findingBytes: 32768",
        "",
      ].join("\n"),
      "utf8",
    );
    await expect(loadConfig(join(root, "workflow.yml"))).rejects.toThrow();
  });
});

describe("harness structured-output boundary", () => {
  it("reads output files bounded and rejects overflow before parsing", async () => {
    const root = await mkdtemp(join(tmpdir(), "payload-harness-"));
    payloadRoots.push(root);
    const small = join(root, "small.json");
    await writeFile(small, JSON.stringify({ verdict: "PASS", findings: [] }), "utf8");
    expect(await readHarnessOutput(small, "review")).toContain("PASS");
    const large = join(root, "large.json");
    const handle = await open(large, "w");
    try {
      const chunk = Buffer.alloc(64 * 1024, "x");
      for (let written = 0; written < HARNESS_OUTPUT_MAX_BYTES + 16_384; written += chunk.length) {
        await handle.write(chunk);
      }
    } finally {
      await handle.close();
    }
    await expect(readHarnessOutput(large, "review")).rejects.toBeInstanceOf(HarnessOutputOverflowError);
  });

  it("enforces collection and string ceilings in stage schemas", () => {
    const big = makeSyntheticText(20_000, "finding-");
    expect(() =>
      validateStageOutput("review", { verdict: "PASS", findings: [{ severity: "DEFECT", title: big, evidence: "e", requirement: "r" }] }),
    ).toThrow();
    const many = Array.from({ length: 101 }, (_, index) => ({ severity: "DEFECT", title: `t-${index}`, evidence: "e", requirement: "r" }));
    expect(() => validateStageOutput("review", { verdict: "FAIL", findings: many })).toThrow();
    expect(validateStageOutput("review", { verdict: "PASS", findings: [] })).toEqual({ verdict: "PASS", findings: [] });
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
    expect(utf8Bytes(body)).toBeLessThanOrEqual(limits.publicHistoryBytes * 4);
    const bounded = boundPublicHistory(makeSyntheticText(TEN_MB, "history-"), limits.publicHistoryBytes);
    expect(bounded.truncated).toBe(true);
    expect(bounded.text).toContain("payload truncated by dev-orchestrator");
  });

  it("caps follow-up titles and the assembled record at accepted sizes", () => {
    const limits = resolvePayloadLimits();
    const findings = Array.from({ length: 5 }, (_, index) => ({
      severity: "FOLLOW_UP" as const,
      title: makeSyntheticText(16_000, `followup-${index}-`),
      evidence: "e",
      requirement: "r",
      material: true,
    }));
    const body = buildPullRequestBody({
      issueNumber: 14,
      execution: { status: "COMPLETED", summary: "small summary", validation: [], risks: [] },
      verification: { passed: true, checks: [] },
      findings,
      workflowRequirements: compileIssueExecutionPolicy("").requirements,
    });
    // Five valid 16KB titles previously produced an ~80KB unpublishable body.
    expect(utf8Bytes(body)).toBeLessThanOrEqual(limits.publicHistoryBytes * 4);
    expect(body).toContain("truncated; see local run state");
  });

  it("propagates the configured public-history limit", () => {
    const body = buildPullRequestBody({
      issueNumber: 14,
      execution: { status: "COMPLETED", summary: makeSyntheticText(4000, "summary-"), validation: [], risks: [] },
      verification: { passed: true, checks: [] },
      findings: [],
      workflowRequirements: compileIssueExecutionPolicy("").requirements,
      publicHistoryBytes: 512,
    });
    expect(utf8Bytes(body)).toBeLessThanOrEqual(512 * 4);
    expect(body).toContain("truncated; see local run state");
  });

  it("enforces the independent 60k project ceiling with large overrides", () => {
    const requirements = compileIssueExecutionPolicy("").requirements;
    const longCommand = `check-0-${"c".repeat(16_000)}`;
    const body = buildPullRequestBody({
      issueNumber: 14,
      execution: { status: "COMPLETED", summary: "small summary", validation: [], risks: [] },
      verification: {
        passed: true,
        checks: Array.from({ length: 5 }, (_, index) => ({ command: `check-${index}-${"c".repeat(16_000)}`, passed: true, output: "ok" })),
      },
      findings: [],
      workflowRequirements: requirements,
      publicHistoryBytes: 32_768,
    });
    expect(utf8Bytes(body)).toBeLessThanOrEqual(GITHUB_PR_BODY_MAX_BYTES);
    expect(utf8Bytes(body)).toBeLessThanOrEqual(32_768 * 4);
    expect(body).toContain("Fresh independent review");
    expect(body).toContain("Adversarial security review");
    // Per-check display is bounded: the full 16k command never appears.
    expect(body).not.toContain(longCommand.slice(0, 1000));
    expect(body).toContain("5/5 checks passed");
  });

  it("preserves gates with 100 checks, max summary, and multibyte input", () => {
    const requirements = compileIssueExecutionPolicy("").requirements;
    for (const publicHistoryBytes of [512, 4096, 65_536]) {
      const checks = Array.from({ length: 100 }, (_, index) => ({
        command: `check-${index}-${"c".repeat(500)}-😀-multibyte`,
        passed: index % 2 === 0,
        output: "ok",
      }));
      const body = buildPullRequestBody({
        issueNumber: 14,
        execution: { status: "COMPLETED", summary: `${"s".repeat(15_000)}-😀-${makeSyntheticText(1000, "tail-")}`, validation: [], risks: [] },
        verification: { passed: false, checks },
        findings: [],
        workflowRequirements: requirements,
        publicHistoryBytes,
      });
      const effectiveCap = Math.min(publicHistoryBytes * 4, GITHUB_PR_BODY_MAX_BYTES);
      expect(utf8Bytes(body)).toBeLessThanOrEqual(effectiveCap);
      expect(body).toContain("Closes #14");
      expect(body).toContain("Fresh independent review");
      expect(body).toContain("Adversarial security review");
      expect(body).toContain("checks passed");
      expect(() => new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(body))).not.toThrow();
    }
  });

  it("bounds raw status output with explicit markers", () => {
    const output = boundStatusOutput(makeSyntheticText(TEN_MB, "status-"), DEFAULT_PAYLOAD_LIMITS.statusBytes);
    expect(output.truncated).toBe(true);
    expect(output.text).toContain("payload truncated by dev-orchestrator");
    expect(utf8Bytes(output.text)).toBeLessThanOrEqual(DEFAULT_PAYLOAD_LIMITS.statusBytes);
  });
});

describe("harness output parsing boundary", () => {
  it("parses valid JSON and rejects malformed JSON through the production boundary", () => {
    expect(parseHarnessOutput(`{"a":1}`, "plan")).toEqual({ a: 1 });
    expect(() => parseHarnessOutput(`{not-json`, "remediate")).toThrow(HarnessOutputParseError);
    expect(() => parseHarnessOutput(``, "review")).toThrow(HarnessOutputParseError);
  });

  it("classifies missing output at the read boundary", async () => {
    const root = await mkdtemp(join(tmpdir(), "payload-missing-"));
    payloadRoots.push(root);
    await expect(readHarnessOutput(join(root, "does-not-exist.json"), "remediate")).rejects.toBeInstanceOf(HarnessOutputMissingError);
    const dir = join(root, "dir");
    await mkdir(dir, { recursive: true });
    await expect(readHarnessOutput(dir, "plan")).rejects.toBeInstanceOf(HarnessOutputMissingError);
  });
});

describe("review diff capture boundary", () => {
  it("overflows at the Git boundary without materializing large diffs", async () => {
    const { diffAgainstBase, GitDiffOverflowError } = await import("../src/git.js");
    const root = await mkdtemp(join(tmpdir(), "payload-diff-"));
    payloadRoots.push(root);
    const repositoryPath = join(root, "repo");
    const remotePath = join(root, "origin.git");
    await mkdir(repositoryPath, { recursive: true });
    await execa("git", ["init", "--bare", remotePath], { cwd: root });
    await execa("git", ["init", "-b", "main"], { cwd: repositoryPath });
    await execa("git", ["config", "user.email", "payload@example.test"], { cwd: repositoryPath });
    await execa("git", ["config", "user.name", "Payload Test"], { cwd: repositoryPath });
    await writeFile(join(repositoryPath, "base.txt"), "base\n", "utf8");
    await execa("git", ["add", "-A"], { cwd: repositoryPath });
    await execa("git", ["commit", "-m", "base"], { cwd: repositoryPath });
    await execa("git", ["remote", "add", "origin", remotePath], { cwd: repositoryPath });
    await execa("git", ["push", "-u", "origin", "main"], { cwd: repositoryPath });
    // 64 KiB generated change with an 8 KiB capture budget.
    await writeFile(join(repositoryPath, "large.txt"), "x".repeat(64 * 1024), "utf8");
    await execa("git", ["add", "-A"], { cwd: repositoryPath });
    await execa("git", ["commit", "-m", "large"], { cwd: repositoryPath });
    const pin = { worktree: repositoryPath, gitDir: join(repositoryPath, ".git") };
    const failure = await diffAgainstBase(pin, "main", 8 * 1024).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(GitDiffOverflowError);
    // Overflow carries the budget only, never diff content.
    expect((failure as Error).message).toContain("8");
    expect((failure as Error).message.length).toBeLessThan(1000);
    expect((failure as Error).message).not.toContain("x".repeat(100));
    // Small diffs under the same boundary still return content.
    await writeFile(join(repositoryPath, "small.txt"), "small\n", "utf8");
    await execa("git", ["add", "-A"], { cwd: repositoryPath });
    await execa("git", ["commit", "-m", "small"], { cwd: repositoryPath });
    const small = await diffAgainstBase(pin, "main", 1024 * 1024);
    expect(small).toContain("small.txt");
  });

  it("bounds the changed-file listing without retaining filenames", async () => {
    const { changedFilesBetween, GitChangedFilesOverflowError, CHANGED_FILES_MAX_BYTES } = await import("../src/git.js");
    expect(CHANGED_FILES_MAX_BYTES).toBe(1024 * 1024);
    const root = await mkdtemp(join(tmpdir(), "payload-names-"));
    payloadRoots.push(root);
    const repositoryPath = join(root, "repo");
    const remotePath = join(root, "origin.git");
    await mkdir(repositoryPath, { recursive: true });
    await execa("git", ["init", "--bare", remotePath], { cwd: root });
    await execa("git", ["init", "-b", "main"], { cwd: repositoryPath });
    await execa("git", ["config", "user.email", "payload@example.test"], { cwd: repositoryPath });
    await execa("git", ["config", "user.name", "Payload Test"], { cwd: repositoryPath });
    await writeFile(join(repositoryPath, "base.txt"), "base\n", "utf8");
    await execa("git", ["add", "-A"], { cwd: repositoryPath });
    await execa("git", ["commit", "-m", "base"], { cwd: repositoryPath });
    await execa("git", ["remote", "add", "origin", remotePath], { cwd: repositoryPath });
    await execa("git", ["push", "-u", "origin", "main"], { cwd: repositoryPath });
    const pin = { worktree: repositoryPath, gitDir: join(repositoryPath, ".git") };
    const longName = `${"a".repeat(70)}.txt`;
    await writeFile(join(repositoryPath, longName), "changed\n", "utf8");
    await execa("git", ["add", "-A"], { cwd: repositoryPath });
    await execa("git", ["commit", "-m", "change"], { cwd: repositoryPath });
    // Small-but-valid budget over a real listing proves the bound without
    // generating a megabyte of filenames (min process cap is 46 bytes).
    const failure = await changedFilesBetween(pin, "origin/main", "HEAD", 64).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(GitChangedFilesOverflowError);
    expect((failure as Error).message.length).toBeLessThan(1000);
    expect((failure as Error).message).not.toContain("a".repeat(10));
    // The default bound still returns ordinary listings.
    expect(await changedFilesBetween(pin, "origin/main", "HEAD")).toEqual([longName]);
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

  it("blocks an overflowing changed-file list at the review read without a verdict", async () => {
    const { GitChangedFilesOverflowError, productionGitOperations } = await import("../src/git.js");
    const fixture = await createPayloadFixture({});
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness();
    const github = new PayloadFakeGitHub(fixture.issue);
    // Earlier reads (policy strengthening, special-verification kinds) use
    // real data and succeed; only the review-loop read overflows. Call order
    // in this fixture flow: strengthen (1), special verification (2), review
    // (3). Delegating the first two to production proves the review catch.
    let changedFileCalls = 0;
    const git = {
      ...productionGitOperations,
      changedFilesBetween: async (
        pin: Parameters<typeof productionGitOperations.changedFilesBetween>[0],
        fromRef: string,
        toRef?: string,
      ) => {
        changedFileCalls += 1;
        if (changedFileCalls <= 2) {
          return productionGitOperations.changedFilesBetween(pin, fromRef, toRef);
        }
        throw new GitChangedFilesOverflowError(1024 * 1024);
      },
    };
    await new WorkflowRunner(fixture.config, { github, harness, stateStore, git }).runNext();
    const state = await stateStore.load();
    expect(changedFileCalls).toBe(3);
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("capture bound");
    expect(state?.blockedReason).not.toContain("implementation.txt");
    expect(harness.calls).toContain("implement");
    expect(harness.calls).not.toContain("review");
    expect(state?.reviews).toHaveLength(0);
    expect(github.createdPullRequests).toHaveLength(0);
  });

  it("blocks an overflowing changed-file list before write-capable work", async () => {
    const { GitChangedFilesOverflowError, productionGitOperations } = await import("../src/git.js");
    const fixture = await createPayloadFixture({});
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness();
    const github = new PayloadFakeGitHub(fixture.issue);
    const git = {
      ...productionGitOperations,
      changedFilesBetween: async (): Promise<string[]> => {
        throw new GitChangedFilesOverflowError(1024 * 1024);
      },
    };
    await new WorkflowRunner(fixture.config, { github, harness, stateStore, git }).runNext();
    const state = await stateStore.load();
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("capture bound");
    expect(harness.calls).not.toContain("implement");
    expect(harness.calls).not.toContain("remediate");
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

  it("bounds the external blocker comment independently of the stored reason", async () => {
    const evilHeading = `## ${"H".repeat(40_000)}\nBody.\n\n## Goal\nReal goal.\n`;
    const fixture = await createPayloadFixture({ issueBody: evilHeading });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness();
    const github = new PayloadFakeGitHub(fixture.issue);
    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runNext();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect(harness.calls).toEqual([]);
    expect(github.comments).toHaveLength(1);
    expect(utf8Bytes(github.comments[0]!)).toBeLessThanOrEqual(BLOCKER_GITHUB_MAX_BYTES + 512);
  });

  it("holds rejected remediation writes for inspection instead of resuming over them", async () => {
    // Double-charge accounting: scheduling (0→1) plus rejection (1→2)
    // exhausts budget 2, so this recovery fixture uses budget 4 to permit one
    // punished retry after reset.
    const fixture = await createPayloadFixture({ maxReviewCycles: 4 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateOversizedOnce: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toMatch(/uncommitted changes|ambiguous/i);
    expect(blocked?.pendingRemediationFindings).toHaveLength(1);
    expect(blocked?.rejectedWrite).toBeDefined();
    expect(blocked?.rejectedWrite?.headBefore).toBeTruthy();
    const remediateCalls = harness.calls.filter((call) => call === "remediate");
    expect(remediateCalls).toHaveLength(1);

    // Resume without cleaning must not invoke another worker: the ambiguous
    // recovery re-blocks on the dirty tree first.
    await runner.resume();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);

    // After the owner inspects and cleans the partial writes, resume retries
    // the retained remediation and can complete the run.
    const worktree = (await stateStore.load())!.worktreePath!;
    await rm(join(worktree, "remediation-evil.txt"), { force: true });
    await runner.resume();
    const state = await stateStore.load();
    expect(state?.state).toBe("READY_TO_MERGE");
    expect(state?.rejectedWrite).toBeUndefined();
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(2);
    expect(github.createdPullRequests).toHaveLength(1);
  });

  it("holds a worker-created commit for reset instead of resuming over it", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 4 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateCommitOnce: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.rejectedWrite).toBeDefined();
    const headBefore = blocked?.rejectedWrite?.headBefore;
    const headAfter = blocked?.rejectedWrite?.headAfter;
    expect(headBefore).toBeTruthy();
    expect(headAfter).toBeTruthy();
    expect(headAfter).not.toBe(headBefore);
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);

    // Clean tree at the untrusted commit must not clear the blocker or run
    // another worker.
    await runner.resume();
    const stillBlocked = await stateStore.load();
    expect(stillBlocked?.state).toBe("BLOCKED");
    expect(stillBlocked?.rejectedWrite?.headBefore).toBe(headBefore);
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);

    // Reset to the pre-call SHA plus a clean tree permits the retained retry.
    const worktree = stillBlocked!.worktreePath!;
    await execa("git", ["reset", "--hard", headBefore!], { cwd: worktree });
    await runner.resume();
    const done = await stateStore.load();
    expect(done?.state).toBe("READY_TO_MERGE");
    expect(done?.rejectedWrite).toBeUndefined();
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(2);
    expect(github.createdPullRequests).toHaveLength(1);
  });

  it("keeps budget exhaustion even after worktree reset", async () => {
    // Budget 2 is exhausted by scheduling (0→1) plus rejection (1→2);
    // resetting must not override exhaustion.
    const fixture = await createPayloadFixture({ maxReviewCycles: 2 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateOversizedOnce: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    const worktree = (await stateStore.load())!.worktreePath!;
    await rm(join(worktree, "remediation-evil.txt"), { force: true });
    await runner.resume();
    const exhausted = await stateStore.load();
    expect(exhausted?.state).toBe("BLOCKED");
    expect(exhausted?.blockedReason).toMatch(/budget was exhausted/i);
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);
  });

  it("routes malformed remediation JSON through rejected-write recovery", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 4 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateParseErrorOnce: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.rejectedWrite).toBeDefined();
    expect(blocked?.pendingRemediationFindings).toHaveLength(1);
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);

    await runner.resume();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);

    const worktree = (await stateStore.load())!.worktreePath!;
    await rm(join(worktree, "remediation-evil.txt"), { force: true });
    await runner.resume();
    expect((await stateStore.load())?.state).toBe("READY_TO_MERGE");
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(2);
  });

  it("routes missing remediation output to a plain blocker without SHA recovery", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 4 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateMissingOnce: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toMatch(/missing or unreadable/i);
    expect(blocked?.rejectedWrite).toBeUndefined();
    expect(blocked?.pendingRemediationFindings).toHaveLength(1);
  });

  it("rejects malformed plan output without accepting a plan", async () => {
    const fixture = await createPayloadFixture({});
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ planParseErrorOnce: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runNext();
    const state = await stateStore.load();
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toMatch(/rejected|not valid JSON/i);
    expect(state?.plan).toBeUndefined();
    expect(github.createdPullRequests).toHaveLength(0);
  });

  it("permits the first freshly scheduled remediation at the budget", async () => {
    for (const source of ["review", "verification"] as const) {
      const fixture = await createPayloadFixture(
        source === "review" ? { maxReviewCycles: 1 } : { maxVerificationRemediations: 1 },
      );
      const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
      const harness = new PayloadFakeHarness(
        source === "review" ? { reviewDefectFirst: true } : {},
      );
      const github = new PayloadFakeGitHub(fixture.issue);
      // Verification source needs a verification failure to schedule; force it
      // via failing argv validation (string form would quote the -e script
      // into a harmless string literal and pass).
      if (source === "verification") {
        fixture.config.validation = [["node", "-e", "process.exit(1)"]];
      }
      const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });
      await runner.runNext();
      const state = await stateStore.load();
      // First attempt ran (or was admitted) rather than being rejected by a
      // premature >= check.
      expect(harness.calls).toContain("remediate");
      expect(state).toBeDefined();
    }
  });

  it("blocks exhausted resumed remediation without invoking a worker", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 1 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, alwaysOversizedRemediate: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    const firstCalls = harness.calls.filter((call) => call === "remediate").length;
    expect(firstCalls).toBe(1);

    const worktree = (await stateStore.load())!.worktreePath!;
    // Clean all partial writes; budget is exhausted so no retry may run.
    await execa("git", ["clean", "-fd"], { cwd: worktree }).catch(() => undefined);
    const { readdir } = await import("node:fs/promises");
    for (const entry of await readdir(worktree).catch(() => [] as string[])) {
      if (entry.startsWith("remediation-evil")) await rm(join(worktree, entry), { force: true });
    }
    await runner.resume();
    await runner.resume();
    expect(harness.calls.filter((call) => call === "remediate").length).toBe(firstCalls);
    expect((await stateStore.load())?.blockedReason).toMatch(/budget was exhausted|Rejected .* write not yet recovered|pre-call HEAD/i);
  });

  it("requires manual recovery when the pre-call SHA is unknown", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 4 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateOversizedOnce: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.rejectedWrite?.headBefore).toBeTruthy();
    // Simulate an unknown pre-call SHA (e.g. fresh tree with no HEAD probe).
    await stateStore.save({ ...blocked!, rejectedWrite: { stage: "remediation", headBefore: null, headAfter: blocked!.rejectedWrite!.headAfter } });
    const worktree = blocked!.worktreePath!;
    await rm(join(worktree, "remediation-evil.txt"), { force: true });
    await runner.resume();
    const stillBlocked = await stateStore.load();
    expect(stillBlocked?.state).toBe("BLOCKED");
    expect(stillBlocked?.blockedReason).toMatch(/pre-call HEAD is unknown|manual recovery|fresh run/i);
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);
  });

  it("charges an interrupted scheduling reservation against the budget", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 1 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateCrashOnce: true });
    const github = new PayloadFakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await expect(runner.runNext()).rejects.toThrow(/simulated harness crash/);
    const interrupted = await stateStore.load();
    // Scheduling reserved the attempt (0→1) before the crash.
    expect(interrupted?.pendingRemediationFindings).toHaveLength(1);
    expect(interrupted?.reviewCycle).toBe(1);
    // Resume is a resumed retry, not a fresh reservation: budget exhausted.
    await runner.resume();
    const exhausted = await stateStore.load();
    expect(exhausted?.state).toBe("BLOCKED");
    expect(exhausted?.blockedReason).toMatch(/budget was exhausted/i);
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);
  });

  it("allows owner-decision continuation within the admitted attempt", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 1 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateNeedsOwnerOnce: true });
    const github = new PayloadDecisionGitHub(fixture.issue, "Yes, proceed");
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext({ watch: true, pollSeconds: 0 });
    const done = await stateStore.load();
    // First remediate NEEDS_OWNER, decision answered, second remediate ran
    // within the same admitted attempt even though counter equals max.
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(2);
    expect(done?.state).toBe("READY_TO_MERGE");
    expect(github.createdPullRequests).toHaveLength(1);
  });

  it("preserves owner-decision admission when the answer arrives on a later resume", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 1 });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateNeedsOwnerOnce: true });
    const github = new PayloadDecisionGitHub(fixture.issue, "Yes, proceed");
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    // First attempt pauses for an owner answer that does NOT arrive during
    // this run.
    await runner.runNext();
    const paused = await stateStore.load();
    expect(paused?.state).toBe("WAITING_FOR_OWNER");
    expect(paused?.pendingRemediationFindings).toHaveLength(1);
    expect(paused?.reviewCycle).toBe(1);
    expect(paused?.pendingRemediationOwnerContinuation).toBe(true);
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(1);

    // The answer arrives later: resume must continue the admitted attempt
    // instead of rejecting 1>=1 as an exhausted retry.
    await runner.resume({ watch: true, pollSeconds: 0 });
    const done = await stateStore.load();
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(2);
    expect(done?.state).toBe("READY_TO_MERGE");
    expect(done?.pendingRemediationOwnerContinuation).toBeUndefined();
    expect(github.createdPullRequests).toHaveLength(1);
  });

  it("survives a crash immediately after the acknowledged owner-gate checkpoint", async () => {
    const fixture = await createPayloadFixture({ maxReviewCycles: 1 });
    const statePath = join(fixture.root, "state", "run.json");
    const harness = new PayloadFakeHarness({ reviewDefectFirst: true, remediateNeedsOwnerOnce: true });
    const github = new PayloadDecisionGitHub(fixture.issue, "Yes, proceed");
    const crashingStore = new CrashAfterGateStateStore(statePath);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore: crashingStore });

    // Crash after the acknowledged WAITING_FOR_OWNER checkpoint is durable.
    // With the pre-fix two-save sequence this left a valid owner request with
    // no continuation token; the fixed gate checkpoint carries it.
    await expect(runner.runNext()).rejects.toThrow(/injected crash after owner gate/i);
    const checkpoint = await new StateStore(statePath).load();
    expect(checkpoint?.state).toBe("WAITING_FOR_OWNER");
    expect(checkpoint?.pendingDecisionComment).toBeDefined();
    expect(checkpoint?.pendingRemediationFindings).toHaveLength(1);
    expect(checkpoint?.pendingRemediationOwnerContinuation).toBe(true);

    // Fresh process: new runner over the same durable stores, answer arrives.
    const freshStore = new StateStore(statePath);
    const freshRunner = new WorkflowRunner(fixture.config, { github, harness, stateStore: freshStore });
    await freshRunner.resume({ watch: true, pollSeconds: 0 });
    const done = await freshStore.load();
    expect(harness.calls.filter((call) => call === "remediate")).toHaveLength(2);
    expect(done?.state).toBe("READY_TO_MERGE");
    expect(github.createdPullRequests).toHaveLength(1);
  });

  it("preserves verification owner-decision admission on a later resume", async () => {
    const fixture = await createPayloadFixture({ maxVerificationRemediations: 1 });
    // Argv form: the string form would quote the -e script into a harmless
    // string literal that exits 0.
    fixture.config.validation = [["node", "-e", "process.exit(1)"]];
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new PayloadFakeHarness({ remediateNeedsOwnerOnce: true });
    const github = new PayloadDecisionGitHub(fixture.issue, "Yes, proceed");
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const paused = await stateStore.load();
    expect(paused?.state).toBe("WAITING_FOR_OWNER");
    expect(paused?.pendingRemediationSource).toBe("verification");
    expect(paused?.verificationRemediationCycle).toBe(1);
    expect(paused?.pendingRemediationOwnerContinuation).toBe(true);

    await runner.resume({ watch: true, pollSeconds: 0 });
    // Continuation ran (verification remediation completed at least once
    // more); it must not have been rejected as exhausted before running.
    expect(harness.calls.filter((call) => call === "remediate").length).toBeGreaterThanOrEqual(2);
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
  async latestDecision(): Promise<string | null> { return (await this.inspectDecision()).answer; }
  async inspectDecision(): Promise<import("../src/github.js").DecisionInspection> { return { answer: null, nearMiss: null }; }
  async getRepositoryOwnerType(): Promise<"User"> { return "User"; }
  async findOpenPullRequestForIssue(): Promise<{ number: number; url: string } | null> { return null; }
  async createPullRequest(): Promise<{ number: number; url: string }> {
    const pr = { number: 101, url: "https://example.test/pulls/101" };
    this.createdPullRequests.push(pr);
    return pr;
  }
}

class PayloadDecisionGitHub extends PayloadFakeGitHub {
  constructor(issue: GitHubIssue, private readonly answer: string) { super(issue); }
  override async latestDecision(): Promise<string | null> { return this.answer; }
  override async inspectDecision(): Promise<import("../src/github.js").DecisionInspection> { return { answer: this.answer, nearMiss: null }; }
}

/**
 * Crashes immediately after the acknowledged WAITING_FOR_OWNER checkpoint is
 * durable: the save carrying both the comment identity and the remediation
 * admission token succeeds, then the process is lost before runNext returns.
 */
class CrashAfterGateStateStore extends StateStore {
  private crashed = false;
  override async save(state: RunState): Promise<void> {
    await super.save(state);
    if (!this.crashed && state.state === "WAITING_FOR_OWNER" && state.pendingDecisionComment && state.pendingRemediationOwnerContinuation) {
      this.crashed = true;
      throw new Error("injected crash after owner gate checkpoint");
    }
  }
}

class PayloadFakeHarness {
  readonly calls: string[] = [];
  private reviewCalls = 0;
  private remediateCalls = 0;
  private planCalls = 0;
  constructor(private readonly options: { largeImplementation?: boolean; oversizedReview?: boolean; reviewDefectFirst?: boolean; remediateOversizedOnce?: boolean; remediateParseErrorOnce?: boolean; remediateMissingOnce?: boolean; remediateCommitOnce?: boolean; remediateNeedsOwnerOnce?: boolean; planParseErrorOnce?: boolean; alwaysOversizedRemediate?: boolean; remediateCrashOnce?: boolean } = {}) {}
  async refine(): Promise<never> { throw new Error("not used"); }
  async plan(): Promise<PlanResult> {
    this.calls.push("plan");
    this.planCalls += 1;
    if (this.options.planParseErrorOnce && this.planCalls === 1) {
      const { HarnessOutputParseError } = await import("../src/harness.js");
      throw new HarnessOutputParseError("plan", "Harness plan output is not valid JSON (test fixture). No result was accepted.");
    }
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
    this.reviewCalls += 1;
    if (this.options.oversizedReview) {
      return {
        verdict: "FAIL",
        findings: [{ severity: "DEFECT", title: makeSyntheticText(ONE_MB, "oversized-finding-"), evidence: "e", requirement: "r" }],
      };
    }
    if (this.options.reviewDefectFirst && this.reviewCalls === 1) {
      return {
        verdict: "FAIL",
        findings: [{ severity: "DEFECT", title: "Payload defect", evidence: "synthetic", requirement: "bench" }],
      };
    }
    return { verdict: "PASS", findings: [] };
  }
  async remediate(cwd: string): Promise<ExecutionResult> {
    this.calls.push("remediate");
    this.remediateCalls += 1;
    if (this.options.remediateCrashOnce && this.remediateCalls === 1) {
      await writeFile(join(cwd, "remediation-partial.txt"), "partial before crash\n", "utf8");
      throw new Error("simulated harness crash after scheduling reservation");
    }
    if (this.options.remediateParseErrorOnce && this.remediateCalls === 1) {
      await writeFile(join(cwd, "remediation-evil.txt"), "untrusted partial write\n", "utf8");
      const { HarnessOutputParseError } = await import("../src/harness.js");
      throw new HarnessOutputParseError("remediate", "Harness remediate output is not valid JSON (test fixture). No result was accepted.");
    }
    if (this.options.remediateMissingOnce && this.remediateCalls === 1) {
      await writeFile(join(cwd, "remediation-evil.txt"), "untrusted partial write\n", "utf8");
      const { HarnessOutputMissingError } = await import("../src/harness.js");
      throw new HarnessOutputMissingError("remediate", "Harness remediate output file is missing or unreadable (test fixture). No result was accepted.");
    }
    if (this.options.remediateCommitOnce && this.remediateCalls === 1) {
      await writeFile(join(cwd, "remediation-evil.txt"), "untrusted committed write\n", "utf8");
      await execa("git", ["add", "-A"], { cwd });
      await execa("git", ["-c", "user.email=payload@example.test", "-c", "user.name=Payload Test", "commit", "-m", "untrusted worker commit"], { cwd });
      return { status: "COMPLETED", summary: makeSyntheticText(20_000, "oversized-summary-"), validation: [], risks: [] };
    }
    if (this.options.remediateNeedsOwnerOnce && this.remediateCalls === 1) {
      await writeFile(join(cwd, "remediation.txt"), "remediated\n", "utf8");
      return { status: "NEEDS_OWNER", summary: "Needs owner.", validation: [], risks: [], decision: { category: "scope", question: "Proceed?", recommendation: "Yes", durability: "issue-only" } };
    }
    if (this.options.alwaysOversizedRemediate) {
      await writeFile(join(cwd, `remediation-evil-${this.remediateCalls}.txt`), "untrusted partial write\n", "utf8");
      return { status: "COMPLETED", summary: makeSyntheticText(20_000, "oversized-summary-"), validation: [], risks: [] };
    }
    if (this.options.remediateOversizedOnce && this.remediateCalls === 1) {
      await writeFile(join(cwd, "remediation-evil.txt"), "untrusted partial write\n", "utf8");
      return { status: "COMPLETED", summary: makeSyntheticText(20_000, "oversized-summary-"), validation: [], risks: [] };
    }
    await writeFile(join(cwd, "remediation.txt"), "remediated\n", "utf8");
    return { status: "COMPLETED", summary: "Remediated.", validation: [], risks: [] };
  }
  async verify(): Promise<{ kind: "external-service"; passed: boolean; evidence: string[]; findings: [] }> {
    this.calls.push("verify");
    return { kind: "external-service", passed: true, evidence: ["ok"], findings: [] };
  }
}

async function createPayloadFixture(options: { issueBody?: string; maxReviewCycles?: number; maxVerificationRemediations?: number }): Promise<{ root: string; config: OrchestratorConfig; issue: GitHubIssue }> {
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
      maxReviewCycles: options.maxReviewCycles ?? 2,
      maxVerificationRemediations: options.maxVerificationRemediations ?? 1,
      validation: ["node -e \"process.exit(0)\""],
      preflight: { requiredEnv: [], commands: ["node --version"] },
      modelPolicy: {},
    },
  };
}
