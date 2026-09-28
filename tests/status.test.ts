import { describe, expect, it } from "vitest";
import { formatRunStatus } from "../src/status.js";
import type { RunState } from "../src/types.js";

function state(overrides: Partial<RunState> = {}): RunState {
  return {
    schemaVersion: 1,
    repository: "owner/repository",
    repositoryPath: "/tmp/repository",
    issueNumber: 5,
    issueTitle: "Operator-friendly status",
    state: "PLANNING",
    branch: "issue/5-operator-friendly-status",
    worktreePath: "/tmp/worktree",
    policy: {
      requirements: {
        normalImplementationFlow: true,
        ownerDecisionFirst: false,
        freshIndependentReview: true,
        adversarialSecurityReview: false,
        browserVerification: "no",
        migrationVerification: "no",
        externalServiceVerification: "no",
        productionCredentialsRequired: false,
        ownerMergeRequired: true
      },
      validation: ["pnpm test"],
      risk: "normal",
      dependencies: []
    },
    reviewCycle: 1,
    verificationRemediationCycle: 2,
    reviews: [],
    specialVerifications: [],
    ownerDecisions: [],
    createdAt: "2026-09-12T10:00:00.000Z",
    updatedAt: "2026-09-12T10:01:00.000Z",
    ...overrides
  };
}

describe("run status formatter", () => {
  it("summarizes in-progress state and the next action", () => {
    const output = formatRunStatus(state());
    expect(output).toContain("Issue #5 — Operator-friendly status");
    expect(output).toContain("State: PLANNING");
    expect(output).toContain("Last durable checkpoint: PLANNING state persisted");
    expect(output).toContain("Validation: not run");
    expect(output).toContain("Recommended next action: Run resume to continue planning.");
  });

  it("includes owner decision details", () => {
    const output = formatRunStatus(state({
      state: "WAITING_FOR_OWNER",
      pendingDecision: {
        category: "architecture",
        question: "Which convention should be used?",
        recommendation: "Use the existing convention.",
        durability: "issue-only"
      }
    }));
    expect(output).toContain("Which convention should be used?");
    expect(output).toContain("recommended: Use the existing convention.");
    expect(output).toContain("Answer the pending decision on GitHub, then run resume.");
    expect(output).toContain("waiting, nothing seen yet");
  });

  it("shows the persisted rejected reply while the gate is pending", () => {
    const value = state({
      state: "WAITING_FOR_OWNER",
      pendingDecision: { category: "scope", question: "Proceed?", recommendation: "Wait", durability: "issue-only" },
      lastDecisionNearMiss: { reason: "wrong-account", author: "other", commentId: 4, observedAt: "2026-01-01T00:00:00Z" }
    });
    const output = formatRunStatus(value);
    expect(output).toContain("waiting, a reply was seen but not accepted (wrong-account; author @other)");
    expect(output).toContain("`/decision <answer>`");
    expect(output).not.toContain("nothing seen");
  });

  it("makes blocked handoffs explicit", () => {
    const output = formatRunStatus(state({
      state: "BLOCKED",
      blockedReason: "Verification failed",
      plan: { status: "READY", plan: ["Implement"], affectedAreas: ["workflow"], risks: [], verificationPlan: [] },
      execution: { status: "COMPLETED", summary: "Implemented changes", validation: [], risks: [] },
      implementationSha: "impl-sha",
      verification: { passed: false, checks: [{ command: "pnpm test", passed: false, output: "test failed" }] },
      verificationSha: "impl-sha"
    }));
    expect(output).toContain("Blocked handoff:");
    expect(output).toContain("completed evidence: plan");
    expect(output).toContain("failed attempt details: verification pnpm test: failed — test failed");
    expect(output).toContain("retry history: 1 review remediation cycle(s), 2 verification remediation cycle(s)");
    expect(output).toContain("Resolve the blocker or decide how to proceed, then run resume.");
  });

  it("never describes an interrupted implementation as completed", () => {
    const output = formatRunStatus(state({
      state: "BLOCKED",
      blockedReason: "Uncommitted changes with no completed structured result",
      worktreePath: "/tmp/dirty-worktree"
    }));
    expect(output).toContain("interrupted");
    expect(output).not.toContain("implementation COMPLETED");
    expect(output).toContain("ambiguous partial writes");
  });

  it("gives a correction action for public-history blockers", () => {
    const output = formatRunStatus(state({
      state: "BLOCKED",
      blockedReason: "Finalization blocked on public-history content: Public history contains forbidden internal attribution (harness/model/agent attribution)."
    }));
    expect(output).toContain("--corrected-summary");
  });

  it("gives a restore action for a missing backlog row", () => {
    const output = formatRunStatus(state({
      state: "BLOCKED",
      blockedReason: "Finalization blocked: Backlog row for #42 not found."
    }));
    expect(output).toContain("backlog row");
  });

  it("reports a merge-ready PR and final checkpoint", () => {    const output = formatRunStatus(state({
      state: "READY_TO_MERGE",
      finalSha: "final-sha",
      reviewedSha: "reviewed-sha",
      pullRequest: { number: 12, url: "https://example.test/pull/12" }
    }));
    expect(output).toContain("Last durable checkpoint: finalization/PR publication");
    expect(output).toContain("final: final-sha");
    expect(output).toContain("Pull request: #12 https://example.test/pull/12");
    expect(output).toContain("Inspect the PR and merge it as the owner.");
  });

  it("surfaces an output-limit bound instead of a generic failed check", () => {
    const output = formatRunStatus(state({
      state: "BLOCKED",
      blockedReason: "Deterministic verification output exceeded the configured bound (pnpm test, bound 1048576 bytes, failure output-limit). Raise commandLimits.maxOutputBytes in workflow.yml.",
      verification: { passed: false, checks: [{ command: "pnpm test", passed: false, output: "truncated", failure: "output-limit", truncated: true }] }
    }));
    expect(output).toContain("pnpm test: output-limit (bound exceeded)");
    expect(output).toContain("1048576 bytes");
    expect(output).toContain("output-limit (exceeded command output bound");
  });
});
