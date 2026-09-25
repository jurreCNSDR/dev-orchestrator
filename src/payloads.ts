import { truncateUtf8 } from "./process.js";
import type {
  ExecutionResult,
  PlanResult,
  ReviewResult,
  SpecialVerificationResult,
} from "./types.js";

/**
 * Bounded prompt, diff and workflow-evidence payloads (#14).
 *
 * These limits keep harness context, memory and state-write costs bounded
 * when issues, diffs or repeated review cycles grow. They are documented
 * constants with optional `payloadLimits` overrides in `workflow.yml`.
 * Policy parsing always uses the complete issue body; bounding applies to
 * prompt construction, durable evidence and operator/public output.
 * Oversized authoritative inputs block instead of producing an apparently
 * complete result.
 */
export const DEFAULT_PAYLOAD_LIMITS = {
  /** Maximum issue-contract bytes interpolated into any prompt. */
  issueBodyBytes: 32_768,
  /** Maximum diff bytes interpolated into a review prompt. */
  diffBytes: 131_072,
  /** Maximum total bytes for any assembled harness prompt. */
  promptBytes: 262_144,
  /** Maximum bytes per finding field and per special-verification evidence entry. */
  findingBytes: 16_000,
  /** Maximum bytes per owner-decision field. Never silently truncated. */
  decisionBytes: 16_000,
  /** Maximum bytes for formatted `status` output. */
  statusBytes: 8_192,
  /** Maximum bytes per public-history summary block (changelog/PR). */
  publicHistoryBytes: 4_096,
} as const;

export type PayloadLimits = {
  issueBodyBytes: number;
  diffBytes: number;
  promptBytes: number;
  findingBytes: number;
  decisionBytes: number;
  statusBytes: number;
  publicHistoryBytes: number;
};

export function resolvePayloadLimits(
  configured?: Partial<PayloadLimits>,
): PayloadLimits {
  return { ...DEFAULT_PAYLOAD_LIMITS, ...configured };
}

export const PAYLOAD_MARKER_PREFIX = "...[payload truncated by dev-orchestrator";

export interface BoundedText {
  text: string;
  truncated: boolean;
  originalBytes: number;
  retainedBytes: number;
}

export function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function truncationMarker(originalBytes: number, retainedBytes: number): string {
  return `\n${PAYLOAD_MARKER_PREFIX}: original ${originalBytes} bytes, retained ${retainedBytes} bytes]...\n`;
}

/** Deterministic UTF-8-safe truncation with explicit size metadata. */
export function boundText(value: string, maxBytes: number): BoundedText {
  const originalBytes = utf8Bytes(value);
  if (originalBytes <= maxBytes) {
    return { text: value, truncated: false, originalBytes, retainedBytes: originalBytes };
  }
  const markerOverhead = utf8Bytes(truncationMarker(originalBytes, maxBytes));
  const budget = Math.max(0, maxBytes - markerOverhead);
  // Reserve room for the marker, then report the retained size deterministically.
  const head = truncateUtf8(value, budget, "");
  const retainedBytes = utf8Bytes(head);
  const marker = truncationMarker(originalBytes, retainedBytes);
  return {
    text: `${head}${marker}`,
    truncated: true,
    originalBytes,
    retainedBytes,
  };
}

/** Sections preserved first when an issue contract must be shortened. */
const ISSUE_SECTION_PRIORITY = [
  "workflow requirements",
  "acceptance criteria",
  "verification requirements",
  "dependencies / blocked by",
  "blocked by",
  "dependencies",
  "risk",
  "goal",
  "out of scope",
  "phase",
  "why now",
  "relevant repo docs",
] as const;

function splitMarkdownSections(body: string): Array<{ heading: string; text: string }> {
  const lines = body.split(/\r?\n/);
  const sections: Array<{ heading: string; text: string }> = [];
  let currentHeading = "(preamble)";
  let current: string[] = [];
  const flush = () => {
    sections.push({ heading: currentHeading, text: current.join("\n") });
    current = [];
  };
  for (const line of lines) {
    const match = line.match(/^#{1,6}\s+(.+?)\s*$/);
    if (match) {
      flush();
      currentHeading = match[1]!.trim();
    } else {
      current.push(line);
    }
  }
  flush();
  return sections;
}

/**
 * Bound an issue contract while preserving decision-relevant sections first.
 * Callers must treat `truncated=true` as incomplete evidence: policy parsing
 * uses the full body, but write-capable work and passing gates must block.
 */
export function boundIssueContract(body: string, maxBytes: number): BoundedText & {
  preservedSections: string[];
  omittedSections: string[];
} {
  const originalBytes = utf8Bytes(body);
  if (originalBytes <= maxBytes) {
    return {
      text: body,
      truncated: false,
      originalBytes,
      retainedBytes: originalBytes,
      preservedSections: splitMarkdownSections(body).map((section) => section.heading),
      omittedSections: [],
    };
  }
  const sections = splitMarkdownSections(body);
  const rank = (heading: string): number => {
    const normalized = heading.toLowerCase();
    const index = ISSUE_SECTION_PRIORITY.indexOf(normalized as (typeof ISSUE_SECTION_PRIORITY)[number]);
    return index < 0 ? ISSUE_SECTION_PRIORITY.length : index;
  };
  const ordered = [...sections].sort((a, b) => rank(a.heading) - rank(b.heading));
  const preserved: Array<{ heading: string; text: string }> = [];
  const omitted: string[] = [];
  let used = 0;
  const headerReserve = 512;
  for (const section of ordered) {
    const rendered = `## ${section.heading}\n${section.text}`.trimEnd();
    const size = utf8Bytes(rendered) + 2;
    if (used + size + headerReserve <= maxBytes) {
      preserved.push({ heading: section.heading, text: section.text });
      used += size;
    } else {
      omitted.push(section.heading);
    }
  }
  // Preserve original section order in the retained output.
  const retainedSections = sections.filter((section) =>
    preserved.some((item) => item.heading === section.heading && item.text === section.text),
  );
  const retainedBody = retainedSections
    .map((section) =>
      section.heading === "(preamble)" ? section.text : `## ${section.heading}\n${section.text}`.trimEnd(),
    )
    .join("\n\n")
    .trim();
  const header =
    `${PAYLOAD_MARKER_PREFIX}: issue contract original ${originalBytes} bytes exceeds ${maxBytes} bytes. ` +
    `Preserved sections: ${preserved.map((item) => item.heading).join(", ") || "none"}. ` +
    `Omitted sections: ${omitted.join(", ") || "none"}. ` +
    `This is incomplete evidence: do not treat the issue as fully specified.]...\n\n`;
  const markerBytes = utf8Bytes(header) + utf8Bytes(truncationMarker(originalBytes, used));
  const bodyBudget = Math.max(0, maxBytes - utf8Bytes(header) - 128);
  const boundedBody = boundText(retainedBody, bodyBudget);
  void markerBytes;
  const text = `${header}${boundedBody.text}`;
  return {
    text,
    truncated: true,
    originalBytes,
    retainedBytes: utf8Bytes(text),
    preservedSections: preserved.map((item) => item.heading),
    omittedSections: omitted,
  };
}

export interface BoundedDiff {
  text: string;
  truncated: boolean;
  originalBytes: number;
  retainedBytes: number;
  changedFiles: string[];
}

/**
 * Bound a diff while keeping the changed-file list visible. The file list is
 * decision-relevant context: a truncated diff must name what was omitted so
 * review cannot silently pass on unseen files.
 */
export function boundDiff(diff: string, changedFiles: string[], maxBytes: number): BoundedDiff {
  const originalBytes = utf8Bytes(diff);
  if (originalBytes <= maxBytes) {
    return { text: diff, truncated: false, originalBytes, retainedBytes: originalBytes, changedFiles };
  }
  const fileHeader = `Changed files (${changedFiles.length}):\n${changedFiles.slice(0, 200).join("\n")}${changedFiles.length > 200 ? `\n...[and ${changedFiles.length - 200} more files]...` : ""}\n\n`;
  const header =
    `${PAYLOAD_MARKER_PREFIX}: diff original ${originalBytes} bytes exceeds ${maxBytes} bytes. ` +
    `Review is incomplete: narrow the implementation scope or split the issue before review.]...\n\n${fileHeader}`;
  const bodyBudget = Math.max(0, maxBytes - utf8Bytes(header) - 128);
  const bounded = boundText(diff, bodyBudget);
  const text = `${header}${bounded.text}`;
  return {
    text,
    truncated: true,
    originalBytes,
    retainedBytes: utf8Bytes(text),
    changedFiles,
  };
}

/** Enforce the total assembled-prompt ceiling. Truncation here blocks: prompt instructions must not be silently cut. */
export function checkPromptBudget(prompt: string, maxBytes: number): string | null {
  const size = utf8Bytes(prompt);
  if (size <= maxBytes) return null;
  return (
    `Assembled prompt is ${size} bytes and exceeds the ${maxBytes} byte prompt budget. ` +
    `Narrow the issue scope, split the issue, or reduce the diff before retrying. No harness call was made.`
  );
}

export function issuePayloadBlockReason(body: string, limits: PayloadLimits): string | null {
  const size = utf8Bytes(body);
  if (size <= limits.issueBodyBytes) return null;
  const bounded = boundIssueContract(body, limits.issueBodyBytes);
  return (
    `Issue contract is ${size} bytes and exceeds the ${limits.issueBodyBytes} byte issue budget. ` +
    `Preserved sections: ${bounded.preservedSections.join(", ") || "none"}; ` +
    `omitted sections: ${bounded.omittedSections.join(", ") || "none"}. ` +
    `Narrow the issue scope or split it into smaller issues, then retry. No write-capable work was started and no gate was passed.`
  );
}

export function diffPayloadBlockReason(
  diff: string,
  changedFiles: string[],
  limits: PayloadLimits,
): string | null {
  const size = utf8Bytes(diff);
  if (size <= limits.diffBytes) return null;
  return (
    `Implementation diff is ${size} bytes across ${changedFiles.length} file(s) and exceeds the ${limits.diffBytes} byte review budget. ` +
    `Files: ${changedFiles.slice(0, 20).join(", ") || "none"}${changedFiles.length > 20 ? ` (and ${changedFiles.length - 20} more)` : ""}. ` +
    `Narrow the implementation scope or split the issue before review. No review verdict was recorded.`
  );
}

function oversizedStrings(values: string[], maxBytes: number): string[] {
  return values.filter((value) => utf8Bytes(value) > maxBytes);
}

/**
 * Fail closed on oversized harness output. Safe evidence may carry truncation
 * markers in state, but authoritative decisions and actionable findings must
 * never be silently shortened into an apparent complete result.
 */
export function harnessPayloadBlockReason(
  result: PlanResult | ExecutionResult | ReviewResult | SpecialVerificationResult,
  limits: PayloadLimits,
): string | null {
  if ("verdict" in result) {
    const findings = result.findings.flatMap((finding) => [
      finding.title,
      finding.evidence,
      finding.requirement,
      finding.suggestedFix ?? "",
    ]);
    if (oversizedStrings(findings, limits.findingBytes).length) {
      return (
        `Harness review output exceeds the ${limits.findingBytes} byte finding budget. ` +
        `Ask the owner to narrow the issue scope or split the issue, then retry. No review verdict was accepted.`
      );
    }
    return null;
  }
  if ("kind" in result) {
    const values = [...result.evidence, ...result.findings.flatMap((finding) => [finding.title, finding.evidence, finding.requirement])];
    if (oversizedStrings(values, limits.findingBytes).length) {
      return (
        `Harness special-verification output exceeds the ${limits.findingBytes} byte evidence budget. ` +
        `Narrow the verification scope or split the issue, then retry. No verification pass was accepted.`
      );
    }
    return null;
  }
  if ("plan" in result) {
    const evidence = [...result.plan, ...result.affectedAreas, ...result.risks, ...result.verificationPlan];
    if (oversizedStrings(evidence, limits.findingBytes).length) {
      return (
        `Harness plan output exceeds the ${limits.findingBytes} byte evidence budget. ` +
        `Narrow the issue scope or split the issue, then retry. No plan was accepted.`
      );
    }
  } else {
    const evidence = [...result.validation, ...result.risks];
    if (oversizedStrings(evidence, limits.findingBytes).length) {
      return (
        `Harness execution output exceeds the ${limits.findingBytes} byte evidence budget. ` +
        `Narrow the issue scope or split the issue, then retry. No execution result was accepted.`
      );
    }
  }
  const decision = result.decision;
  if (decision) {
    const values = [decision.question, decision.recommendation, ...(decision.options ?? []), ...(decision.recordIn ?? [])];
    if (oversizedStrings(values, limits.decisionBytes).length) {
      return (
        `Harness owner-decision output exceeds the ${limits.decisionBytes} byte decision budget. ` +
        `Owner authority must not be silently truncated: clarify or split the issue, then retry. No decision was accepted.`
      );
    }
  }
  if ("summary" in result) {
    if (oversizedStrings([result.summary], limits.findingBytes).length) {
      return (
        `Harness execution summary exceeds the ${limits.findingBytes} byte evidence budget. ` +
        `Narrow the issue scope or split the issue, then retry. No execution result was accepted.`
      );
    }
    const scopeChange = result.scopeChange;
    if (scopeChange) {
      const values = [scopeChange.reason, scopeChange.requiredChange, scopeChange.recommendation];
      if (oversizedStrings(values, limits.decisionBytes).length) {
        return (
          `Harness scope-change output exceeds the ${limits.decisionBytes} byte decision budget. ` +
          `Scope authority must not be silently truncated: clarify or split the issue, then retry.`
        );
      }
    }
  }
  return null;
}

/** Bound operator status output so repeated cycles cannot grow it without limit. */
export function boundStatusOutput(status: string, maxBytes: number): BoundedText {
  return boundText(status, maxBytes);
}

/** Bound public-history summaries so PRs/changelogs reference evidence without duplicating it. */
export function boundPublicHistory(value: string, maxBytes: number): BoundedText {
  return boundText(value, maxBytes);
}

/** Deterministic synthetic fixture for tests and benchmarks. */
export function makeSyntheticText(bytes: number, seed = "payload-fixture-"): string {
  if (bytes <= 0) return "";
  const chunk = `${seed}0123456789abcdef; `;
  const repeats = Math.ceil(bytes / Buffer.byteLength(chunk));
  const text = chunk.repeat(repeats);
  const buffer = Buffer.from(text, "utf8");
  // Slice on a UTF-8 boundary deterministically.
  let end = Math.min(bytes, buffer.length);
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end).toString("utf8");
}
