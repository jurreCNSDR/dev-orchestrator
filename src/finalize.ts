import { mkdtemp, readFile, rename, rm, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { InvalidRepositoryPathError, assertWorktreeRecordBounds, type WorktreeBinding } from "./paths.js";
import { assertPublicHistoryClean } from "./public-history.js";
import { assertRunning } from "./execution-scope.js";
import { DEFAULT_PAYLOAD_LIMITS, boundMetadataName, boundPublicHistory, boundText, utf8Bytes } from "./payloads.js";
import type { ExecutionResult, ReviewFinding, WorkflowRequirements } from "./types.js";
import type { VerificationResult } from "./verify.js";

/** Maximum material follow-ups referenced in public history; the rest collapse into an omission count. */
const MAX_PUBLIC_FOLLOW_UPS = 5;
/** Maximum bytes per follow-up title in public history. */
const FOLLOW_UP_TITLE_BYTES = 500;
/**
 * Conservative project ceiling for PR bodies (UTF-8 bytes).
 * GitHub's Create-PR REST docs describe `body` as a string without a
 * documented maximum, so this is explicitly a project safety ceiling rather
 * than GitHub's documented limit. It applies independently of the configured
 * `publicHistoryBytes` budget via `min(limit*4, GITHUB_PR_BODY_MAX_BYTES)`.
 */
export const GITHUB_PR_BODY_MAX_BYTES = 60_000;
/** Maximum check names listed before collapsing into an omission count. */
const MAX_PUBLIC_CHECKS = 20;
/** Maximum display bytes per check command. */
const CHECK_NAME_BYTES = 200;

export interface FinalizationRecordInput {
  repositoryPath: string;
  backlogPath: string;
  changelogPath: string;
  /**
   * Worktree binding established from validated worktree identity. It is
   * required (never re-derived here) so preparation and application cannot
   * silently bless a substituted tree.
   */
  worktreeBinding: WorktreeBinding;
  repository: string;
  issueNumber: number;
  issueTitle: string;
  execution: ExecutionResult;
  verification: VerificationResult;
  reviewCycle: number;
  findings: ReviewFinding[];
  reviewsRequired: boolean;
  workflowRequirements?: WorkflowRequirements;
  sourceBacklog?: string;
  sourceChangelog?: string;
  historyDate?: string;
  /** Configured public-history budget; defaults to DEFAULT_PAYLOAD_LIMITS. */
  publicHistoryBytes?: number;
}

export async function prepareFinalizationRecords(input: FinalizationRecordInput): Promise<{
  repositoryRoot: string;
  worktreeBinding: WorktreeBinding;
  sourceBacklog: string;
  sourceChangelog: string;
  backlogPath: string;
  backlog: string;
  changelogPath: string;
  changelog: string;
}> {
  const backlogPath = resolve(input.repositoryPath, input.backlogPath);
  const changelogPath = resolve(input.repositoryPath, input.changelogPath);
  await assertWorktreeRecordBounds(input.worktreeBinding, { backlogAbs: backlogPath, changelogAbs: changelogPath });
  const [currentBacklog, currentChangelog] = await Promise.all([readFile(backlogPath, "utf8"), readFile(changelogPath, "utf8")]);
  const backlog = input.sourceBacklog ?? currentBacklog;
  const changelog = input.sourceChangelog ?? currentChangelog;

  const completed = new RegExp(`^\\s*- \\[x\\]\\s+#${input.issueNumber}\\s+—\\s+.+$`, "mi");
  const backlogResult = completed.test(backlog)
    ? backlog
    : (() => {
        const pattern = new RegExp(`(^\\s*- \\[) (\\]\\s+#${input.issueNumber}\\s+—\\s+.+$)`, "m");
        if (!pattern.test(backlog)) throw new Error(`Backlog row for #${input.issueNumber} not found.`);
        return backlog.replace(pattern, "$1x$2");
      })();

  const entry = buildChangelogEntry(input, input.publicHistoryBytes);
  const issueUrl = `https://github.com/${input.repository}/issues/${input.issueNumber}`;
  const changelogResult = changelog.includes(issueUrl)
    ? changelog
    : (() => {
        const firstDatedHeading = changelog.search(/^## \d{4}-\d{2}-\d{2} — /m);
        return firstDatedHeading < 0
          ? `${changelog.trimEnd()}\n\n${entry}`
          : `${changelog.slice(0, firstDatedHeading)}${entry}\n${changelog.slice(firstDatedHeading)}`;
      })();

  // Validate every public-history string before either configured record is written.
  assertPublicHistoryClean([entry, buildPullRequestBody({
    issueNumber: input.issueNumber,
    execution: input.execution,
    verification: input.verification,
    findings: input.findings,
    publicHistoryBytes: input.publicHistoryBytes,
    workflowRequirements: input.workflowRequirements ?? {
      normalImplementationFlow: true,
      ownerDecisionFirst: false,
      freshIndependentReview: input.reviewsRequired,
      adversarialSecurityReview: false,
      browserVerification: "unspecified",
      migrationVerification: "unspecified",
      externalServiceVerification: "unspecified",
      productionCredentialsRequired: false,
      ownerMergeRequired: true
    }
  })]);

  return { repositoryRoot: input.repositoryPath, worktreeBinding: input.worktreeBinding, sourceBacklog: backlog, sourceChangelog: changelog, backlogPath, backlog: backlogResult, changelogPath, changelog: changelogResult };
}

export async function applyFinalizationRecords(records: Awaited<ReturnType<typeof prepareFinalizationRecords>>): Promise<void> {
  const guard = () => assertWorktreeRecordBounds(records.worktreeBinding, { backlogAbs: records.backlogPath, changelogAbs: records.changelogPath });
  await guard();
  const current = await Promise.all([readFile(records.backlogPath, "utf8"), readFile(records.changelogPath, "utf8")]);
  // External-edit conflicts are boundary violations, not crashes: callers
  // convert InvalidRepositoryPathError into the standard BLOCKED handoff.
  if (![records.sourceBacklog, records.backlog].includes(current[0])) throw new InvalidRepositoryPathError("Backlog changed during finalization preparation; refusing to overwrite an external edit.");
  if (![records.sourceChangelog, records.changelog].includes(current[1])) throw new InvalidRepositoryPathError("Changelog changed during finalization preparation; refusing to overwrite an external edit.");
  await replaceRecordsAtomically([
    { path: records.backlogPath, source: records.sourceBacklog, content: records.backlog },
    { path: records.changelogPath, source: records.sourceChangelog, content: records.changelog }
  ], guard);
}

export async function validateFinalizationRecords(records: Awaited<ReturnType<typeof prepareFinalizationRecords>>): Promise<void> {
  await assertWorktreeRecordBounds(records.worktreeBinding, { backlogAbs: records.backlogPath, changelogAbs: records.changelogPath });
  const [backlog, changelog] = await Promise.all([readFile(records.backlogPath, "utf8"), readFile(records.changelogPath, "utf8")]);
  if (backlog !== records.backlog || changelog !== records.changelog) {
    throw new InvalidRepositoryPathError("Finalization commit does not contain the expected generated backlog and changelog contents.");
  }
}

async function replaceRecordsAtomically(records: Array<{ path: string; source: string; content: string }>, guard: () => Promise<void>): Promise<void> {
  const temporaryPaths: Array<string | undefined> = [];
  try {
    for (const [index, record] of records.entries()) {
      assertRunning();
      if (record.source === record.content) continue;
      await guard();
      const temporaryDirectory = await mkdtemp(`${dirname(record.path)}/.finalize-`);
      const temporaryPath = `${temporaryDirectory}/${index}.tmp`;
      temporaryPaths[index] = temporaryPath;
      const handle = await open(temporaryPath, "wx");
      try {
        await handle.writeFile(record.content, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    for (const [index, record] of records.entries()) {
      assertRunning();
      await guard();
      if (record.source !== record.content) await rename(temporaryPaths[index]!, record.path);
    }
  } finally {
    await Promise.all(temporaryPaths.filter(Boolean).map((path) => rm(dirname(path!), { recursive: true, force: true })));
  }
}

/**
 * Public-history builders reference evidence without duplicating it: only the
 * delivery summary, check names, gate outcomes and bounded follow-up titles
 * are published. Command output, finding evidence and owner answers stay in
 * local state. Every component shares the configured budget, and the
 * assembled record is capped as a whole with explicit omission markers.
 */
function boundFollowUpTitles(findings: ReviewFinding[]): { titles: string[]; omitted: number; truncated: boolean } {
  const material = findings.filter((finding) => finding.severity === "FOLLOW_UP" && finding.material);
  const kept = material.slice(0, MAX_PUBLIC_FOLLOW_UPS);
  let truncated = false;
  const titles = kept.map((finding) => {
    const bounded = boundText(finding.title, FOLLOW_UP_TITLE_BYTES);
    if (bounded.truncated) truncated = true;
    return bounded.text;
  });
  return { titles, omitted: material.length - kept.length, truncated };
}

function buildChangelogEntry(
  input: Omit<FinalizationRecordInput, "backlogPath" | "changelogPath" | "worktreeBinding" | "publicHistoryBytes">,
  publicHistoryBytes: number = DEFAULT_PAYLOAD_LIMITS.publicHistoryBytes,
): string {
  const issueUrl = `https://github.com/${input.repository}/issues/${input.issueNumber}`;
  const verified = input.verification.checks.filter((check) => check.passed).map((check) => `\`${check.command}\``).join(", ");
  const followUps = boundFollowUpTitles(input.findings);
  const delivery = boundPublicHistory(input.execution.summary, publicHistoryBytes);
  const title = boundMetadataName(input.issueTitle, 300);
  const followUpText = followUps.titles.length
    ? ` Material follow-up outside scope: ${followUps.titles.join("; ")}.${followUps.omitted > 0 ? ` (${followUps.omitted} more follow-up(s) omitted; see local run state.)` : ""}${followUps.truncated ? " (a follow-up title was truncated; see local run state.)" : ""}${delivery.truncated ? " (delivery summary truncated; see local run state.)" : ""}`
    : " No unresolved in-scope findings remain.";
  const reviewText = input.reviewsRequired ? `Required review gates passed after ${input.reviewCycle} remediation cycle${input.reviewCycle === 1 ? "" : "s"}.` : "No independent review was required by the issue workflow contract.";
  const entry = [`## ${input.historyDate ?? new Date().toISOString().slice(0, 10)} — ${title}`, "", `Implemented [#${input.issueNumber} — ${title}](${issueUrl}).`, "", `- **Delivered:** ${delivery.text}`, `- **Verified:** ${verified || "No configured final verification commands."}`, `- **Review/follow-up:** ${reviewText}${followUpText}`, ""].join("\n");
  // Cap the assembled entry as a whole; components already share the budget,
  // so this marker only fires on adversarial combinations.
  return boundText(entry, publicHistoryBytes * 4).text;
}

export function buildPullRequestBody(input: {
  issueNumber: number;
  execution: ExecutionResult;
  verification: VerificationResult;
  findings: ReviewFinding[];
  workflowRequirements: WorkflowRequirements;
  publicHistoryBytes?: number;
}): string {
  const limit = input.publicHistoryBytes ?? DEFAULT_PAYLOAD_LIMITS.publicHistoryBytes;
  // Independent project ceiling regardless of configured summary budget.
  const effectiveCap = Math.min(limit * 4, GITHUB_PR_BODY_MAX_BYTES);
  const gates = [
    `- Fresh independent review: ${input.workflowRequirements.freshIndependentReview ? "required/passed" : "not required"}`,
    `- Adversarial security review: ${input.workflowRequirements.adversarialSecurityReview ? "required/passed" : "not required"}`,
    `- Browser verification: ${input.workflowRequirements.browserVerification}`,
    `- Migration verification: ${input.workflowRequirements.migrationVerification}`,
    `- External-service verification: ${input.workflowRequirements.externalServiceVerification}`
  ].join("\n");
  const issueRef = `Closes #${input.issueNumber}`;
  const passed = input.verification.checks.filter((check) => check.passed).length;
  const total = input.verification.checks.length;
  const totals = total ? `${passed}/${total} checks passed` : "No configured validation commands";

  // Reserve essentials first: issue ref, gate outcomes, validation totals,
  // section headers and omission notices. Flex content (checks, follow-ups,
  // summary) fits into the remainder so gates survive every configuration.
  const essentialsProbe = [issueRef, "", "## Summary", "", "## Validation", totals, "", "## Workflow gates", gates, "", "## Review", "No unresolved BLOCKER or DEFECT findings remain.", ""].join("\n");
  const essentialsSize = utf8Bytes(essentialsProbe) + 512;
  let flexBudget = Math.max(0, effectiveCap - essentialsSize);

  const checksText = fitCheckNames(input.verification.checks, flexBudget);
  flexBudget = Math.max(0, flexBudget - utf8Bytes(checksText));
  const followUpSection = fitFollowUpSection(input.findings, flexBudget);
  flexBudget = Math.max(0, flexBudget - utf8Bytes(followUpSection.text));
  const summaryBudget = Math.max(0, Math.min(limit, flexBudget));
  const summary = boundPublicHistory(input.execution.summary, summaryBudget);

  const body = [
    issueRef,
    "",
    "## Summary",
    summary.text,
    summary.truncated ? "\n(delivery summary truncated; see local run state for complete evidence.)" : "",
    "",
    "## Validation",
    totals,
    checksText ? checksText : "",
    "",
    "## Workflow gates",
    gates,
    "",
    "## Review",
    "No unresolved BLOCKER or DEFECT findings remain.",
    followUpSection.text,
    ""
  ].filter((part, index, parts) => !(part === "" && parts[index + 1] === "")).join("\n");

  assertPublicHistoryClean([body]);
  // Final safety net: budgeting above should already fit, but cap the
  // assembled record as a whole with an explicit marker.
  const capped = boundText(body, effectiveCap);
  const finalBody = capped.truncated && !capped.text.includes("see local run state")
    ? `${capped.text}\n(publication record truncated to the ${effectiveCap} byte project ceiling; see local run state for complete evidence.)`
    : capped.text;
  assertPublicHistoryClean([finalBody]);
  return finalBody;
}

/**
 * Fit check names into a byte budget, preserving pass/fail markers and an
 * explicit omission count. Each command is bounded individually; when the
 * budget is tiny the totals line (in essentials) still survives.
 */
function fitCheckNames(checks: VerificationResult["checks"], budget: number): string {
  if (!checks.length) return "- No configured validation commands";
  const bounded = checks.map((check) => `- ${check.passed ? "[x]" : "[ ]"} \`${boundMetadataName(check.command, CHECK_NAME_BYTES)}\``);
  const omission = (omitted: number) => `- (and ${omitted} more check(s); see local run state.)`;
  // Try most checks first, then fewer, always keeping the omission notice
  // when any are hidden.
  for (let shown = Math.min(bounded.length, MAX_PUBLIC_CHECKS); shown >= 0; shown--) {
    const hidden = checks.length - shown;
    const candidate = [...bounded.slice(0, shown), ...(hidden > 0 ? [omission(hidden)] : [])].join("\n");
    if (utf8Bytes(candidate) <= budget || shown === 0) {
      if (shown === 0 && utf8Bytes(candidate) > budget) {
        return boundText(candidate, Math.max(0, budget)).text;
      }
      return candidate;
    }
  }
  return `- (${checks.length} check(s) omitted to fit publication budget; see local run state.)`;
}

/** Fit follow-up titles into a byte budget with explicit omission metadata. */
function fitFollowUpSection(findings: ReviewFinding[], budget: number): { text: string } {
  const material = findings.filter((finding) => finding.severity === "FOLLOW_UP" && finding.material);
  if (!material.length) return { text: "" };
  const full = boundFollowUpTitles(findings);
  const render = (count: number): string => {
    const kept = full.titles.slice(0, count);
    const omitted = material.length - kept.length;
    const parts = kept.length ? `\nMaterial follow-up outside this issue:\n${kept.map((title) => `- ${title}`).join("\n")}` : "";
    const omissionLine = omitted > 0 ? `\n- (${omitted} more follow-up(s) omitted; see local run state.)` : "";
    const truncatedLine = full.truncated ? `\n- (a follow-up title was truncated; see local run state.)` : "";
    return `${parts}${omissionLine}${truncatedLine}`;
  };
  for (let count = Math.min(full.titles.length, MAX_PUBLIC_FOLLOW_UPS); count >= 0; count--) {
    const candidate = render(count);
    if (utf8Bytes(candidate) <= budget || count === 0) {
      if (count === 0 && utf8Bytes(candidate) > budget) {
        return { text: boundText(candidate, Math.max(0, budget)).text };
      }
      return { text: candidate };
    }
  }
  return { text: "" };
}
