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
import { boundIssueContract, boundText, checkPromptBudget, resolvePayloadLimits } from "./payloads.js";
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

/**
 * Maximum terminal bytes for the refinement approval preview (#33).
 *
 * Both issue bodies are already bounded individually, but the preview
 * combines them, so it needs its own ceiling. Overflow is marked
 * explicitly by `boundText` instead of growing terminal output.
 */
export const REFINEMENT_PREVIEW_MAX_BYTES = 16_384;
const REFINEMENT_PREVIEW_CONTEXT_LINES = 2;
const REFINEMENT_DIFF_CELL_LIMIT = 1_000_000;

type PreviewOpKind = "equal" | "delete" | "insert";

interface PreviewOp {
  kind: PreviewOpKind;
  line: string;
}

function splitPreviewLines(value: string): string[] {
  if (value === "") return [];
  return value.split(/\r?\n/);
}

function previewSectionHeading(line: string): string | null {
  const match = line.match(/^#{1,6}\s+(.+?)\s*$/);
  return match ? line.trim() : null;
}

function diffPreviewLines(beforeLines: string[], afterLines: string[]): PreviewOp[] {
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const beforeMid = beforeLines.slice(prefix, beforeLines.length - suffix);
  const afterMid = afterLines.slice(prefix, afterLines.length - suffix);
  const middle: PreviewOp[] = [];
  if (beforeMid.length > 0 || afterMid.length > 0) {
    if (beforeMid.length * afterMid.length > REFINEMENT_DIFF_CELL_LIMIT) {
      for (const line of beforeMid) middle.push({ kind: "delete", line });
      for (const line of afterMid) middle.push({ kind: "insert", line });
    } else {
      const rows = beforeMid.length + 1;
      const cols = afterMid.length + 1;
      const table = new Uint32Array(rows * cols);
      for (let i = 1; i <= beforeMid.length; i += 1) {
        for (let j = 1; j <= afterMid.length; j += 1) {
          if (beforeMid[i - 1] === afterMid[j - 1]) {
            table[i * cols + j] = table[(i - 1) * cols + (j - 1)] + 1;
          } else {
            const up = table[(i - 1) * cols + j];
            const left = table[i * cols + (j - 1)];
            table[i * cols + j] = up >= left ? up : left;
          }
        }
      }
      let i = beforeMid.length;
      let j = afterMid.length;
      const reversed: PreviewOp[] = [];
      while (i > 0 && j > 0) {
        if (beforeMid[i - 1] === afterMid[j - 1]) {
          reversed.push({ kind: "equal", line: beforeMid[i - 1] as string });
          i -= 1;
          j -= 1;
        } else if (table[(i - 1) * cols + j] >= table[i * cols + (j - 1)]) {
          reversed.push({ kind: "delete", line: beforeMid[i - 1] as string });
          i -= 1;
        } else {
          reversed.push({ kind: "insert", line: afterMid[j - 1] as string });
          j -= 1;
        }
      }
      while (i > 0) {
        reversed.push({ kind: "delete", line: beforeMid[i - 1] as string });
        i -= 1;
      }
      while (j > 0) {
        reversed.push({ kind: "insert", line: afterMid[j - 1] as string });
        j -= 1;
      }
      reversed.reverse();
      middle.push(...reversed);
    }
  }
  const ops: PreviewOp[] = [];
  for (let index = 0; index < prefix; index += 1) {
    ops.push({ kind: "equal", line: beforeLines[index] as string });
  }
  ops.push(...middle);
  for (let index = 0; index < suffix; index += 1) {
    ops.push({ kind: "equal", line: beforeLines[beforeLines.length - suffix + index] as string });
  }
  return ops;
}

export function renderBodyPreview(before: string, after: string, maxBytes: number = REFINEMENT_PREVIEW_MAX_BYTES): string {
  const ops = diffPreviewLines(splitPreviewLines(before), splitPreviewLines(after));
  const lines = ["--- current issue body", "+++ proposed issue body"];
  const changed = ops.map((op) => op.kind !== "equal");
  if (!changed.some(Boolean)) {
    for (const op of ops) lines.push(`  ${op.line}`);
    return boundText(lines.join("\n"), maxBytes).text;
  }
  const hunks: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < ops.length; index += 1) {
    if (!changed[index]) continue;
    const start = Math.max(0, index - REFINEMENT_PREVIEW_CONTEXT_LINES);
    const end = Math.min(ops.length, index + REFINEMENT_PREVIEW_CONTEXT_LINES + 1);
    const previous = hunks[hunks.length - 1];
    if (previous && start <= previous.end) {
      previous.end = Math.max(previous.end, end);
    } else {
      hunks.push({ start, end });
    }
  }
  let section: string | null = null;
  let opIndex = 0;
  for (const hunk of hunks) {
    while (opIndex < hunk.start) {
      const heading = previewSectionHeading((ops[opIndex] as PreviewOp).line);
      if (heading) section = heading;
      opIndex += 1;
    }
    // The hunk header names the section governing the first change, including
    // headings inside the hunk's own leading context (e.g. a change at the
    // very start of the body whose heading has no preceding ops).
    let headerSection: string | null = section;
    for (let index = hunk.start; index < hunk.end; index += 1) {
      const op = ops[index] as PreviewOp;
      if (op.kind !== "equal") break;
      const heading = previewSectionHeading(op.line);
      if (heading) headerSection = heading;
    }
    section = headerSection;
    lines.push(section ? `@@ ${section} @@` : "@@");
    for (let index = hunk.start; index < hunk.end; index += 1) {
      const op = ops[index] as PreviewOp;
      if (op.kind === "equal") lines.push(`  ${op.line}`);
      else if (op.kind === "delete") lines.push(`- ${op.line}`);
      else lines.push(`+ ${op.line}`);
      const heading = previewSectionHeading(op.line);
      if (heading) section = heading;
    }
    opIndex = hunk.end;
  }
  return boundText(lines.join("\n"), maxBytes).text;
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
