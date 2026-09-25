#!/usr/bin/env tsx
/**
 * Repeatable payload-bounds benchmark (#14).
 *
 * Measures prompt construction, state save/load and representative
 * workflow-stage latency at ~10KB, ~1MB and ~10MB synthetic inputs.
 * Fixtures are deterministic; no network, model or GitHub calls are made.
 *
 * Run: `pnpm bench:payloads`
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planPrompt, reviewPrompt } from "../src/prompts.js";
import { buildPullRequestBody } from "../src/finalize.js";
import { formatRunStatus } from "../src/status.js";
import { StateStore } from "../src/state.js";
import { compileIssueExecutionPolicy } from "../src/workflow-requirements.js";
import {
  boundDiff,
  boundIssueContract,
  checkPromptBudget,
  harnessPayloadBlockReason,
  makeSyntheticText,
  resolvePayloadLimits,
  utf8Bytes,
} from "../src/payloads.js";
import type { RunState } from "../src/types.js";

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

async function main(): Promise<void> {
  const limits = resolvePayloadLimits();
  const policy = compileIssueExecutionPolicy("");
  const rows: Array<Record<string, string>> = [];

  for (const { label, bytes } of SIZES) {
    const issueBody = `## Goal\nBench ${label}.\n\n## Acceptance criteria\nBounded.\n\n## Workflow requirements\n- Normal implementation flow: Yes\n\n## Appendix\n${makeSyntheticText(bytes, `bench-${label}-`)}`;
    const diff = makeSyntheticText(bytes, `diff-${label}-`);
    const changedFiles = ["src/runner.ts", "src/prompts.ts", "src/state.ts"];

    const issueBound = await time(5, () => boundIssueContract(issueBody, limits.issueBodyBytes));
    const diffBound = await time(5, () => boundDiff(diff, changedFiles, limits.diffBytes));
    const planBuilt = await time(5, () =>
      planPrompt({ issueNumber: 14, issueTitle: "bench", issueBody: issueBody.slice(0, 4000), policy }),
    );
    const reviewBuilt = await time(5, () =>
      reviewPrompt({
        kind: "independent",
        issueNumber: 14,
        issueTitle: "bench",
        issueBody: issueBody.slice(0, 4000),
        policy,
        diff: diff.slice(0, Math.min(diff.length, 64_000)),
        validation: ["pnpm test: passed"],
      }),
    );
    const budgetChecked = await time(5, () => checkPromptBudget(planBuilt.result, limits.promptBytes));
    void budgetChecked;
    const harnessChecked = await time(5, () =>
      harnessPayloadBlockReason(
        { status: "READY", plan: [issueBody.slice(0, 1000)], affectedAreas: ["bench"], risks: [], verificationPlan: [] },
        limits,
      ),
    );
    void harnessChecked;

    // State save/load at a representative bounded record size. The stored
    // record itself stays within STATE_LIMITS; the input size column records
    // the synthetic upstream payload that bounding rejected or shortened.
    const root = await mkdtemp(join(tmpdir(), "bench-payload-"));
    try {
      const store = new StateStore(join(root, "run.json"));
      const state: RunState = {
        ...baseState(),
        plan: { status: "READY", plan: [makeSyntheticText(4000, "plan-")], affectedAreas: ["bench"], risks: [], verificationPlan: [] },
        execution: { status: "COMPLETED", summary: makeSyntheticText(4000, "exec-"), validation: [], risks: [] },
        verification: { passed: false, checks: [{ command: "pnpm test", passed: false, output: makeSyntheticText(8000, "out-"), failure: "nonzero-exit" }] },
      };
      const saved = await time(3, () => store.save(state));
      const loaded = await time(5, () => store.load());
      void loaded;
      const statusText = formatRunStatus(state, limits.statusBytes);
      const statusTimed = await time(5, () => formatRunStatus(state, limits.statusBytes));
      const prTimed = await time(5, () =>
        buildPullRequestBody({
          issueNumber: 14,
          execution: state.execution!,
          verification: { passed: true, checks: [] },
          findings: [],
          workflowRequirements: policy.requirements,
        }),
      );
      rows.push({
        input: label,
        inputBytes: String(utf8Bytes(issueBody)),
        "issueBoundMs": issueBound.medianMs.toFixed(2),
        "diffBoundMs": diffBound.medianMs.toFixed(2),
        "planPromptMs": planBuilt.medianMs.toFixed(2),
        "reviewPromptMs": reviewBuilt.medianMs.toFixed(2),
        "stateSaveMs": saved.medianMs.toFixed(2),
        "statusMs": statusTimed.medianMs.toFixed(2),
        "prMs": prTimed.medianMs.toFixed(2),
        "statusBytes": String(utf8Bytes(statusText)),
        "issueTruncated": String(issueBound.result.truncated),
        "diffTruncated": String(diffBound.result.truncated),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  console.log("payload-bounds benchmark (deterministic synthetic fixtures, median of runs)");
  console.table(rows);
  console.log(`limits: ${JSON.stringify(limits)}`);
}

await main();
