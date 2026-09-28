import type { ReviewFinding, RunState } from "./types.js";
import { DEFAULT_PAYLOAD_LIMITS, boundStatusOutput, utf8Bytes } from "./payloads.js";

/**
 * Formats persisted workflow state for an operator. This deliberately reads
 * only RunState so status output remains deterministic and side-effect free.
 * Output is bounded so repeated remediation/review cycles cannot grow it
 * without limit; omission is marked explicitly.
 */
export function formatRunStatus(state: RunState, maxBytes: number = DEFAULT_PAYLOAD_LIMITS.statusBytes): string {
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
    `Blocker: ${compact(state.blockedReason ?? "none", 500)}`,
    `Last GitHub failure: ${compact(state.lastGitHubFailure ?? "none", 500)}`,
    `Pull request: ${state.pullRequest ? `#${state.pullRequest.number} ${state.pullRequest.url}` : "not published"}`,
    `Recommended next action: ${nextAction(state)}`
  ];

  if (state.state === "BLOCKED") {
    lines.splice(lines.length - 1, 0, "", "Blocked handoff:", `- blocker: ${compact(state.blockedReason ?? "unspecified", 500)}`, `- completed evidence: ${completedEvidence(state)}`, `- failed attempt details: ${failedAttemptDetails(state)}`, `- retry history: ${retryHistory(state)}`);
  }

  const output = lines.join("\n");
  if (utf8Bytes(output) <= maxBytes) return output;
  return boundStatusOutput(output, maxBytes).text;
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
  const overflow = state.verification.checks.find((check) => !check.passed && check.failure === "output-limit");
  const base = `${state.verification.passed ? "passed" : "failed"} (${passed}/${total} checks passed)`;
  return overflow ? `${base}; ${overflow.command}: output-limit (bound exceeded)` : base;
}

function reviewSummary(state: RunState): string {
  if (!state.reviews.length && !state.specialVerifications.length) return "not run";
  const reviews = state.reviews.map((record) => `${record.kind} ${record.result.verdict} @ ${record.commitSha}${record.result.findings.length ? ` (${record.result.findings.length} finding(s))` : ""}`).join(", ") || "none";
  const special = state.specialVerifications.map((record) => `${record.result.kind} ${record.result.passed ? "passed" : "failed"} @ ${record.commitSha}${record.result.findings.length ? ` (${record.result.findings.length} finding(s))` : ""}`).join(", ");
  return special ? `${reviews}; special: ${special}` : reviews;
}

function decisionSummary(state: RunState): string {
  if (!state.pendingDecision) return state.ownerDecisions.length ? `${state.ownerDecisions.length} recorded` : "none pending";
  const base = `${state.pendingDecision.category}: ${state.pendingDecision.question} (recommended: ${state.pendingDecision.recommendation})`;
  const nearMiss = state.lastDecisionNearMiss;
  if (!nearMiss) return `${base} — waiting, nothing seen yet`;
  return `${base} — waiting, a reply was seen but not accepted (${nearMiss.reason}; author @${nearMiss.author})`;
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
    details.push(`interrupted/ambiguous partial writes from write-capable execution: ${compact(state.blockedReason, 500)}`);
  }
  if (state.execution && state.execution.status !== "COMPLETED") {
    const risks = state.execution.risks.slice(0, 3).map((risk) => compact(risk, 200)).join("; ");
    details.push(`${state.execution.status}: ${compact(state.execution.summary, 500)}${risks ? `; risks: ${risks}` : ""}${state.execution.risks.length > 3 ? ` (and ${state.execution.risks.length - 3} more risk(s) omitted)` : ""}`);
  }
  // Bound across repeated cycles: summarize counts and keep only the most
  // recent failures. Omission is explicit so status cannot grow without limit.
  const failedChecks = state.verification?.checks.filter((check) => !check.passed) ?? [];
  const recentChecks = failedChecks.slice(-3);
  details.push(...recentChecks.map((check) => check.failure === "output-limit"
    ? `verification ${check.command}: output-limit (exceeded command output bound — raise commandLimits.maxOutputBytes) — ${compact(check.output)}`
    : `verification ${check.command}: ${check.failure ?? "failed"} — ${compact(check.output)}`));
  if (failedChecks.length > recentChecks.length) {
    details.push(`${failedChecks.length - recentChecks.length} earlier failed check(s) omitted`);
  }
  const failedReviews = state.reviews.filter((record) => record.result.verdict === "FAIL").slice(-2);
  details.push(...failedReviews.flatMap((record) => record.result.findings.filter(actionable).slice(0, 3).map((finding) => `review ${record.kind}: ${compact(finding.title)} — ${compact(finding.evidence)}`)));
  const failedSpecial = state.specialVerifications.filter((record) => !record.result.passed).slice(-2);
  details.push(...failedSpecial.flatMap((record) => record.result.findings.filter(actionable).slice(0, 3).map((finding) => `${record.result.kind}: ${compact(finding.title)} — ${compact(finding.evidence)}`)));
  const omittedReviews = state.reviews.filter((record) => record.result.verdict === "FAIL").length - failedReviews.length;
  if (omittedReviews > 0) details.push(`${omittedReviews} earlier failed review(s) omitted`);
  return details.length ? details.join(" | ") : "no structured failed attempt recorded";
}

function retryHistory(state: RunState): string {
  return `${state.reviewCycle} review remediation cycle(s), ${state.verificationRemediationCycle} verification remediation cycle(s); pending source: ${state.pendingRemediationSource ?? "none"}`;
}

function nextAction(state: RunState): string {
  if (state.state === "READY_TO_MERGE") return "Inspect the PR and merge it as the owner.";
  if (state.state === "WAITING_FOR_OWNER") {
    if (state.lastDecisionNearMiss) return `A reply was seen but not accepted (${state.lastDecisionNearMiss.reason}). Post a new \`/decision <answer>\` reply from the decider account, then run resume.`;
    return "Answer the pending decision on GitHub, then run resume.";
  }
  if (state.state === "BLOCKED") {
    const reason = state.blockedReason ?? "";
    if (/pre-flight (?:failed|still fails):[\s\S]*issue title contains forbidden internal attribution/i.test(reason)) {
      return "Rename the issue to remove the offending attribution, then run resume.";
    }
    if (/forbidden internal attribution/i.test(reason)) {
      return "Rename the issue to remove attribution, or resume with --corrected-summary \"...\" rewritten in product/implementation terms.";
    }
    if (/backlog row for #\d+ not found/i.test(reason)) {
      return "Add the missing \"- [ ] #N — ...\" backlog row to the base branch, push it, then run resume.";
    }
    return "Resolve the blocker or decide how to proceed, then run resume.";
  }
  if (state.state === "IMPLEMENTING" && !state.execution) return "Inspect the worktree for ambiguous partial writes; do not assume implementation completed.";
  if (["VERIFYING", "SPECIAL_VERIFYING", "REVIEWING", "SECURITY_REVIEWING", "FINAL_VERIFY", "FINALIZING"].includes(state.state)) return "Run resume to continue from the persisted checkpoint.";
  if (state.state === "PLANNING") return "Run resume to continue planning.";
  return "Run resume to continue the workflow.";
}

function actionable(finding: ReviewFinding): boolean {
  return finding.severity !== "FOLLOW_UP";
}

function compact(value: string, maxChars = 300): string {
  return value.replace(/\s+/g, " ").trim().slice(0, maxChars) || "no details";
}
