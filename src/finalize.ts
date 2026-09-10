import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ExecutionResult, ReviewFinding } from "./types.js";
import type { VerificationResult } from "./verify.js";

export async function markBacklogComplete(
  repositoryPath: string,
  backlogPath: string,
  issueNumber: number
): Promise<void> {
  const path = resolve(repositoryPath, backlogPath);
  const markdown = await readFile(path, "utf8");
  const pattern = new RegExp(`(^\\s*- \\[) (\\]\\s+#${issueNumber}\\s+—\\s+.+$)`, "m");
  if (!pattern.test(markdown)) {
    throw new Error(`Open backlog row for #${issueNumber} not found.`);
  }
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
}): Promise<void> {
  const path = resolve(input.repositoryPath, input.changelogPath);
  const markdown = await readFile(path, "utf8");
  const date = new Date().toISOString().slice(0, 10);
  const verified = input.verification.checks
    .filter((check) => check.passed)
    .map((check) => `\`${check.command}\``)
    .join(", ");
  const followUps = input.findings.filter((finding) => finding.severity === "FOLLOW_UP");
  const followUpText = followUps.length
    ? ` Follow-up outside scope: ${followUps.map((finding) => finding.title).join("; ")}.`
    : " No unresolved in-scope review findings remain.";

  const entry = [
    `## ${date} — ${input.issueTitle}`,
    "",
    `Implemented [#${input.issueNumber} — ${input.issueTitle}](https://github.com/${input.repository}/issues/${input.issueNumber}).`,
    "",
    `- **Delivered:** ${input.execution.summary}`,
    `- **Verified:** ${verified || "No configured final verification commands."}`,
    `- **Review/follow-up:** Independent review passed after ${input.reviewCycle} remediation cycle${input.reviewCycle === 1 ? "" : "s"}.${followUpText}`,
    ""
  ].join("\n");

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
}): string {
  const checks = input.verification.checks
    .map((check) => `- ${check.passed ? "[x]" : "[ ]"} \`${check.command}\``)
    .join("\n");
  const followUps = input.findings.filter((finding) => finding.severity === "FOLLOW_UP");

  return [
    `Closes #${input.issueNumber}`,
    "",
    "## Summary",
    input.execution.summary,
    "",
    "## Validation",
    checks || "- No configured validation commands",
    "",
    "## Independent review",
    "No unresolved BLOCKER or DEFECT findings remain.",
    followUps.length ? `\nFollow-up outside this issue:\n${followUps.map((f) => `- ${f.title}`).join("\n")}` : "",
    ""
  ].join("\n");
}
