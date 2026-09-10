import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { assertPublicHistoryClean } from "./public-history.js";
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

  const date = new Date().toISOString().slice(0, 10);
  const verified = input.verification.checks
    .filter((check) => check.passed)
    .map((check) => `\`${check.command}\``)
    .join(", ");
  const followUps = input.findings.filter((finding) => finding.severity === "FOLLOW_UP" && finding.material);
  const followUpText = followUps.length
    ? ` Material follow-up outside scope: ${followUps.map((finding) => finding.title).join("; ")}.`
    : " No unresolved in-scope findings remain.";
  const reviewText = input.reviewsRequired
    ? `Required review gates passed after ${input.reviewCycle} remediation cycle${input.reviewCycle === 1 ? "" : "s"}.`
    : "No independent review was required by the issue workflow contract.";

  const entry = [
    `## ${date} — ${input.issueTitle}`,
    "",
    `Implemented [#${input.issueNumber} — ${input.issueTitle}](${issueUrl}).`,
    "",
    `- **Delivered:** ${input.execution.summary}`,
    `- **Verified:** ${verified || "No configured final verification commands."}`,
    `- **Review/follow-up:** ${reviewText}${followUpText}`,
    ""
  ].join("\n");

  assertPublicHistoryClean([entry]);

  const firstDatedHeading = markdown.search(/^## \d{4}-\d{2}-\d{2} — /m);
  if (firstDatedHeading < 0) {
    await writeFile(path, `${markdown.trimEnd()}\n\n${entry}`, "utf8");
    return;
  }

  await writeFile(
    path,
    `${markdown.slice(0, firstDatedHeading)}${entry}\n${markdown.slice(firstDatedHeading)}`,
    "utf8"
  );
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
