import type { ReviewFinding, RunState } from "./types.js";

/**
 * Formats persisted workflow state for an operator. This deliberately reads
 * only RunState so status output remains deterministic and side-effect free.
 */
export function formatRunStatus(state: RunState): string {
  const lines = [
    `Issue #${state.issueNumber} — ${state.issueTitle}`,
    `State: ${state.state}`,
    `Branch: ${state.branch}`,
    `Worktree: ${state.worktreePath ?? "not created"}`,
    `Last durable checkpoint: ${checkpoint(state)} (${state.updatedAt})`,
    "",
    "SHAs:",
    `- base: ${state.baseSha ?? "not recorded"}`,
    `- implementation: ${state.implementationSha ?? "not recorded"}`,
    `- verification: ${state.verificationSha ?? "not recorded"}`,
    `- reviewed: ${state.reviewedSha ?? "not recorded"}`,
    `- final: ${state.finalSha ?? "not recorded"}`,
    "",
    `Validation: ${validationSummary(state)}`,
    `Reviews: ${reviewSummary(state)}`,
    `Retries/remediation: ${state.reviewCycle} review, ${state.verificationRemediationCycle} verification`,
    `Owner decision: ${decisionSummary(state)}`,
    `Blocker: ${state.blockedReason ?? "none"}`,
    `Last GitHub failure: ${state.lastGitHubFailure ?? "none"}`,
    `Pull request: ${state.pullRequest ? `#${state.pullRequest.number} ${state.pullRequest.url}` : "not published"}`,
    `Recommended next action: ${nextAction(state)}`
  ];

  if (state.state === "BLOCKED") {
    lines.splice(lines.length - 1, 0, "", "Blocked handoff:", `- blocker: ${state.blockedReason ?? "unspecified"}`, `- completed evidence: ${completedEvidence(state)}`, `- failed attempt details: ${failedAttemptDetails(state)}`, `- retry history: ${retryHistory(state)}`);
  }

  return lines.join("\n");
}

function checkpoint(state: RunState): string {
  if (state.pullRequest || state.finalSha) return "finalization/PR publication";
  if (state.reviewedSha) return "review boundary";
  if (state.verificationSha) return "verification checkpoint";
  if (state.implementationSha) return "implementation checkpoint";
  if (state.baseSha) return "worktree/base checkpoint";
  return `${state.state} state persisted`;
}

function validationSummary(state: RunState): string {
  if (!state.verification) return "not run";
  const passed = state.verification.checks.filter((check) => check.passed).length;
  const total = state.verification.checks.length;
  return `${state.verification.passed ? "passed" : "failed"} (${passed}/${total} checks passed)`;
}

function reviewSummary(state: RunState): string {
  if (!state.reviews.length && !state.specialVerifications.length) return "not run";
  const reviews = state.reviews.map((record) => `${record.kind} ${record.result.verdict} @ ${record.commitSha}${record.result.findings.length ? ` (${record.result.findings.length} finding(s))` : ""}`).join(", ") || "none";
  const special = state.specialVerifications.map((record) => `${record.result.kind} ${record.result.passed ? "passed" : "failed"} @ ${record.commitSha}${record.result.findings.length ? ` (${record.result.findings.length} finding(s))` : ""}`).join(", ");
  return special ? `${reviews}; special: ${special}` : reviews;
}

function decisionSummary(state: RunState): string {
  if (!state.pendingDecision) return state.ownerDecisions.length ? `${state.ownerDecisions.length} recorded` : "none pending";
  return `${state.pendingDecision.category}: ${state.pendingDecision.question} (recommended: ${state.pendingDecision.recommendation})`;
}

function completedEvidence(state: RunState): string {
  const evidence: string[] = [];
  if (state.plan) evidence.push(`plan ${state.plan.status}`);
  if (state.execution?.status === "COMPLETED" && state.implementationSha) evidence.push(`implementation ${state.implementationSha}`);
  if (state.verification?.passed && state.verificationSha) evidence.push(`verification ${state.verificationSha}`);
  const passedReviews = state.reviews.filter((record) => record.result.verdict === "PASS").length;
  if (passedReviews) evidence.push(`${passedReviews} passing review record(s)`);
  if (state.finalSha) evidence.push(`final ${state.finalSha}`);
  return evidence.length ? evidence.join(", ") : "none beyond persisted workflow state";
}

function failedAttemptDetails(state: RunState): string {
  const details: string[] = [];
  if (state.blockedReason?.match(/uncommitted changes|partial write|ambiguous/i)) {
    details.push(`interrupted/ambiguous partial writes from write-capable execution: ${state.blockedReason}`);
  }
  if (state.execution && state.execution.status !== "COMPLETED") {
    details.push(`${state.execution.status}: ${state.execution.summary || "no summary"}${state.execution.risks.length ? `; risks: ${state.execution.risks.join("; ")}` : ""}`);
  }
  const failedChecks = state.verification?.checks.filter((check) => !check.passed) ?? [];
  details.push(...failedChecks.map((check) => `verification ${check.command}: ${check.failure ?? "failed"} — ${compact(check.output)}`));
  details.push(...state.reviews.filter((record) => record.result.verdict === "FAIL").flatMap((record) => record.result.findings.filter(actionable).map((finding) => `review ${record.kind}: ${finding.title} — ${compact(finding.evidence)}`)));
  details.push(...state.specialVerifications.filter((record) => !record.result.passed).flatMap((record) => record.result.findings.filter(actionable).map((finding) => `${record.result.kind}: ${finding.title} — ${compact(finding.evidence)}`)));
  return details.length ? details.join(" | ") : "no structured failed attempt recorded";
}

function retryHistory(state: RunState): string {
  return `${state.reviewCycle} review remediation cycle(s), ${state.verificationRemediationCycle} verification remediation cycle(s); pending source: ${state.pendingRemediationSource ?? "none"}`;
}

function nextAction(state: RunState): string {
  if (state.state === "READY_TO_MERGE") return "Inspect the PR and merge it as the owner.";
  if (state.state === "WAITING_FOR_OWNER") return "Answer the pending decision on GitHub, then run resume.";
  if (state.state === "BLOCKED") return "Resolve the blocker or decide how to proceed, then run resume.";
  if (state.state === "IMPLEMENTING" && !state.execution) return "Inspect the worktree for ambiguous partial writes; do not assume implementation completed.";
  if (["VERIFYING", "SPECIAL_VERIFYING", "REVIEWING", "SECURITY_REVIEWING", "FINAL_VERIFY", "FINALIZING"].includes(state.state)) return "Run resume to continue from the persisted checkpoint.";
  if (state.state === "PLANNING") return "Run resume to continue planning.";
  return "Run resume to continue the workflow.";
}

function actionable(finding: ReviewFinding): boolean {
  return finding.severity !== "FOLLOW_UP";
}

function compact(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 300) || "no details";
}
