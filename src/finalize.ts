import { mkdtemp, readFile, rename, rm, writeFile, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { assertWorktreeRecordBounds } from "./paths.js";
import { assertPublicHistoryClean } from "./public-history.js";
import { assertRunning } from "./execution-scope.js";
import type { ExecutionResult, ReviewFinding, WorkflowRequirements } from "./types.js";
import type { VerificationResult } from "./verify.js";

export async function markBacklogComplete(
  repositoryPath: string,
  backlogPath: string,
  issueNumber: number
): Promise<void> {
  const path = resolve(repositoryPath, backlogPath);
  const markdown = await readFile(path, "utf8");
  const completed = new RegExp(`^\\s*- \\[x\\]\\s+#${issueNumber}\\s+—\\s+.+$`, "mi");
  if (completed.test(markdown)) return;

  const pattern = new RegExp(`(^\\s*- \\[) (\\]\\s+#${issueNumber}\\s+—\\s+.+$)`, "m");
  if (!pattern.test(markdown)) throw new Error(`Backlog row for #${issueNumber} not found.`);
  await writeFile(path, markdown.replace(pattern, "$1x$2"), "utf8");
}

export interface FinalizationRecordInput {
  repositoryPath: string;
  backlogPath: string;
  changelogPath: string;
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
}

export async function prepareFinalizationRecords(input: FinalizationRecordInput): Promise<{
  repositoryRoot: string;
  sourceBacklog: string;
  sourceChangelog: string;
  backlogPath: string;
  backlog: string;
  changelogPath: string;
  changelog: string;
}> {
  const backlogPath = resolve(input.repositoryPath, input.backlogPath);
  const changelogPath = resolve(input.repositoryPath, input.changelogPath);
  await assertWorktreeRecordBounds(input.repositoryPath, { backlogAbs: backlogPath, changelogAbs: changelogPath });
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

  const entry = buildChangelogEntry(input);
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

  return { repositoryRoot: input.repositoryPath, sourceBacklog: backlog, sourceChangelog: changelog, backlogPath, backlog: backlogResult, changelogPath, changelog: changelogResult };
}

export async function applyFinalizationRecords(records: Awaited<ReturnType<typeof prepareFinalizationRecords>>): Promise<void> {
  const guard = () => assertWorktreeRecordBounds(records.repositoryRoot, { backlogAbs: records.backlogPath, changelogAbs: records.changelogPath });
  await guard();
  const current = await Promise.all([readFile(records.backlogPath, "utf8"), readFile(records.changelogPath, "utf8")]);
  if (![records.sourceBacklog, records.backlog].includes(current[0])) throw new Error("Backlog changed during finalization preparation; refusing to overwrite an external edit.");
  if (![records.sourceChangelog, records.changelog].includes(current[1])) throw new Error("Changelog changed during finalization preparation; refusing to overwrite an external edit.");
  await replaceRecordsAtomically([
    { path: records.backlogPath, source: records.sourceBacklog, content: records.backlog },
    { path: records.changelogPath, source: records.sourceChangelog, content: records.changelog }
  ], guard);
}

export async function validateFinalizationRecords(records: Awaited<ReturnType<typeof prepareFinalizationRecords>>): Promise<void> {
  const [backlog, changelog] = await Promise.all([readFile(records.backlogPath, "utf8"), readFile(records.changelogPath, "utf8")]);
  if (backlog !== records.backlog || changelog !== records.changelog) {
    throw new Error("Finalization commit does not contain the expected generated backlog and changelog contents.");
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

export async function insertChangelogEntry(input: {
  repositoryPath: string;
  changelogPath: string;
  repository: string;
  issueNumber: number;
  issueTitle: string;
  execution: ExecutionResult;
  verification: VerificationResult;
  reviewCycle: number;
  findings: ReviewFinding[];
  reviewsRequired: boolean;
}): Promise<void> {
  const path = resolve(input.repositoryPath, input.changelogPath);
  const markdown = await readFile(path, "utf8");
  const issueUrl = `https://github.com/${input.repository}/issues/${input.issueNumber}`;
  if (markdown.includes(issueUrl)) return;
  const entry = buildChangelogEntry(input);
  assertPublicHistoryClean([entry]);
  const firstDatedHeading = markdown.search(/^## \d{4}-\d{2}-\d{2} — /m);
  const result = firstDatedHeading < 0
    ? `${markdown.trimEnd()}\n\n${entry}`
    : `${markdown.slice(0, firstDatedHeading)}${entry}\n${markdown.slice(firstDatedHeading)}`;
  await writeFile(path, result, "utf8");
}

function buildChangelogEntry(input: Omit<FinalizationRecordInput, "backlogPath" | "changelogPath">): string {
  const issueUrl = `https://github.com/${input.repository}/issues/${input.issueNumber}`;
  const verified = input.verification.checks.filter((check) => check.passed).map((check) => `\`${check.command}\``).join(", ");
  const followUps = input.findings.filter((finding) => finding.severity === "FOLLOW_UP" && finding.material);
  const followUpText = followUps.length ? ` Material follow-up outside scope: ${followUps.map((finding) => finding.title).join("; ")}.` : " No unresolved in-scope findings remain.";
  const reviewText = input.reviewsRequired ? `Required review gates passed after ${input.reviewCycle} remediation cycle${input.reviewCycle === 1 ? "" : "s"}.` : "No independent review was required by the issue workflow contract.";
  return [`## ${input.historyDate ?? new Date().toISOString().slice(0, 10)} — ${input.issueTitle}`, "", `Implemented [#${input.issueNumber} — ${input.issueTitle}](${issueUrl}).`, "", `- **Delivered:** ${input.execution.summary}`, `- **Verified:** ${verified || "No configured final verification commands."}`, `- **Review/follow-up:** ${reviewText}${followUpText}`, ""].join("\n");
}

export function buildPullRequestBody(input: {
  issueNumber: number;
  execution: ExecutionResult;
  verification: VerificationResult;
  findings: ReviewFinding[];
  workflowRequirements: WorkflowRequirements;
}): string {
  const checks = input.verification.checks
    .map((check) => `- ${check.passed ? "[x]" : "[ ]"} \`${check.command}\``)
    .join("\n");
  const followUps = input.findings.filter((finding) => finding.severity === "FOLLOW_UP" && finding.material);
  const gates = [
    `- Fresh independent review: ${input.workflowRequirements.freshIndependentReview ? "required/passed" : "not required"}`,
    `- Adversarial security review: ${input.workflowRequirements.adversarialSecurityReview ? "required/passed" : "not required"}`,
    `- Browser verification: ${input.workflowRequirements.browserVerification}`,
    `- Migration verification: ${input.workflowRequirements.migrationVerification}`,
    `- External-service verification: ${input.workflowRequirements.externalServiceVerification}`
  ].join("\n");

  const body = [
    `Closes #${input.issueNumber}`,
    "",
    "## Summary",
    input.execution.summary,
    "",
    "## Validation",
    checks || "- No configured validation commands",
    "",
    "## Workflow gates",
    gates,
    "",
    "## Review",
    "No unresolved BLOCKER or DEFECT findings remain.",
    followUps.length ? `\nMaterial follow-up outside this issue:\n${followUps.map((finding) => `- ${finding.title}`).join("\n")}` : "",
    ""
  ].join("\n");

  assertPublicHistoryClean([body]);
  return body;
}
