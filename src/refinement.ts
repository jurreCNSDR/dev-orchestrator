import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import type { OrchestratorConfig } from "./config.js";
import type { GitHubIssue, GitHubPort } from "./github.js";
import type { CodingHarness } from "./harness.js";
import { refinementPrompt } from "./prompts.js";
import { formatResolvedPaths, normalizeConfigPaths } from "./paths.js";
import { compileIssueExecutionPolicy, findWorkflowPolicyWeakenings } from "./workflow-requirements.js";
import { resolveModelProfile } from "./model-policy.js";
import { validateRefinementResult } from "./harness.js";
import { boundIssueContract, checkPromptBudget, resolvePayloadLimits } from "./payloads.js";
import { HarnessOutputMissingError, HarnessOutputOverflowError, HarnessOutputParseError, HarnessTimeoutError } from "./harness.js";
import type { RefinementResult } from "./types.js";

export interface RefinementOptions {
  github?: GitHubPort;
  harness?: CodingHarness;
  confirm?: (question: string) => Promise<boolean>;
  write?: (line: string) => void;
}

export interface RefinementOutcome {
  issue: GitHubIssue;
  result: RefinementResult;
  applied: boolean;
}

export async function refineIssue(
  config: OrchestratorConfig,
  issueNumber: number,
  dependencies: RefinementOptions & { github: GitHubPort; harness: CodingHarness }
): Promise<RefinementOutcome> {
  const write = dependencies.write ?? console.log;
  // This service owns admission: every caller gets path validation and the
  // normalized summary before any adapter runs, not just CLI callers.
  const resolved = await normalizeConfigPaths(config);
  write(`Resolved repository paths:\n${formatResolvedPaths(resolved)}`);
  const issue = await dependencies.github.getIssue(issueNumber);
  if (!dependencies.harness.refine) throw new Error("The configured harness does not support issue refinement.");

  const policy = compileIssueExecutionPolicy(issue.body, config);
  const payloadLimits = resolvePayloadLimits(config.payloadLimits);
  const boundedIssue = boundIssueContract(issue.body, payloadLimits.issueBodyBytes);
  const prompt = refinementPrompt({
    issueNumber: issue.number,
    issueTitle: issue.title,
    issueBody: boundedIssue.truncated ? boundedIssue.text : issue.body,
  });
  const overBudget = checkPromptBudget(prompt, payloadLimits.promptBytes);
  if (overBudget) {
    throw new Error(`${overBudget} Narrow the issue scope or split it before refining.`);
  }
  let result: RefinementResult;
  try {
    result = validateRefinementResult(await dependencies.harness.refine(
      config.repositoryPath,
      prompt,
      resolveModelProfile("refine", policy, config.modelPolicy)
    ));
  } catch (error) {
    if (error instanceof HarnessTimeoutError) {
      throw new Error(`${error.message} No refinement result was accepted.`);
    }
    if (error instanceof HarnessOutputOverflowError || error instanceof HarnessOutputParseError) {
      throw new Error(`${error.message} Narrow the issue scope or split it before refining.`);
    }
    if (error instanceof HarnessOutputMissingError) {
      throw new Error(`${error.message} No refinement result was accepted.`);
    }
    throw error;
  }
  if (boundedIssue.truncated && result.status === "READY") {
    throw new Error(
      `Refinement input exceeded the ${payloadLimits.issueBodyBytes} byte issue budget ` +
      `(omitted sections: ${boundedIssue.omittedSections.join(", ") || "unknown"}). ` +
      `A READY proposal from incomplete evidence cannot be trusted: narrow or split the issue and rerun refinement.`,
    );
  }
  const weakenings = findWorkflowPolicyWeakenings(issue.body, result.proposedBody);
  if (weakenings.length) {
    throw new Error(`Refinement weakens explicit workflow requirements: ${weakenings.join(", ")}. No preview or GitHub update was performed.`);
  }

  write(`Refinement for #${issue.number}: ${issue.title}`);
  write("\nRepository evidence:");
  for (const item of result.evidence) write(`- ${item}`);
  if (result.questions.length) {
    write("\nMaterial questions:");
    for (const question of result.questions) write(`- ${question.question}\n  Recommendation: ${question.recommendation}`);
  }
  if (result.splitRecommendation) {
    write(`\nSplit/prerequisite recommendation: ${result.splitRecommendation.rationale}`);
    for (const slice of result.splitRecommendation.proposedSlices) write(`- ${slice}`);
    for (const prerequisite of result.splitRecommendation.prerequisites ?? []) write(`- Prerequisite: ${prerequisite}`);
  }

  write(`\nStatus: ${result.status}`);
  write(`\n${renderBodyPreview(issue.body, result.proposedBody)}`);

  const eligible = result.status === "READY" && result.questions.length === 0 && !result.splitRecommendation;
  if (!eligible) {
    write("\nThis refinement is informational only and cannot update GitHub until the issue is clarified and rerun.");
    return { issue, result, applied: false };
  }
  if (!dependencies.github.updateIssue) {
    write("\nGitHub issue updates are unavailable; no mutation was performed.");
    return { issue, result, applied: false };
  }

  const confirm = dependencies.confirm ?? confirmInTerminal;
  const approved = await confirm("Replace the GitHub issue body with this proposal? [y/N] ");
  if (!approved) {
    write("\nDeclined; GitHub was not changed.");
    return { issue, result, applied: false };
  }
  const currentIssue = await dependencies.github.getIssue(issue.number);
  if (currentIssue.body !== issue.body) {
    write("\nThe GitHub issue changed while it was being refined; no update was performed. Rerun refinement to review the latest body.");
    return { issue: currentIssue, result, applied: false };
  }
  await dependencies.github.updateIssue(issue.number, { body: result.proposedBody });
  write("\nGitHub issue body updated. Title and other issue metadata were preserved.");
  return { issue, result, applied: true };
}

export function renderBodyPreview(before: string, after: string): string {
  const lines = ["--- current issue body", "+++ proposed issue body"];
  for (const line of before.split("\n")) lines.push(`- ${line}`);
  for (const line of after.split("\n")) lines.push(`+ ${line}`);
  return lines.join("\n");
}

async function confirmInTerminal(question: string): Promise<boolean> {
  if (!input.isTTY || !output.isTTY) return false;
  const readline = createInterface({ input, output });
  try {
    const answer = await readline.question(question);
    return /^(y|yes)$/i.test(answer.trim());
  } finally {
    readline.close();
  }
}
