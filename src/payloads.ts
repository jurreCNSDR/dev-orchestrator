import { truncateUtf8 } from "./process.js";
import { STATE_LIMITS } from "./state.js";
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
 *
 * Every bounding helper guarantees its output never exceeds the requested
 * byte ceiling, including truncation metadata: headings, file paths and
 * markers are budgeted together with the body they describe.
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

/** Durable per-string ceiling (`STATE_LIMITS.string`). Acceptance limits are
 * clamped to this value so validated harness output always survives
 * persistence untruncated; anything larger is rejected, never shortened. */
export const DURABLE_STRING_BYTES = STATE_LIMITS.string;

/** Maximum raw harness-output file bytes read before JSON parsing. Large
 * enough for legitimate stage results with headroom; overflow becomes an
 * actionable rejection instead of unbounded memory use. */
export const HARNESS_OUTPUT_MAX_BYTES = 1024 * 1024;

/** Maximum blocker-reason bytes duplicated into the external GitHub comment.
 * The durable state copy keeps up to `STATE_LIMITS.string` bytes; the
 * external diagnostic is capped independently and lower so crafted headings,
 * paths or command output cannot be amplified into an oversized public
 * comment. Omission is marked explicitly. */
export const BLOCKER_GITHUB_MAX_BYTES = 8_000;

/** Maximum display bytes per section heading or file path inside truncation
 * metadata. Longer names are shortened with an ellipsis; omission counts
 * preserve the totals. */
export const METADATA_NAME_MAX_BYTES = 120;

/** Maximum names listed in truncation metadata before collapsing the rest
 * into an explicit omission count. */
export const METADATA_NAME_MAX_COUNT = 20;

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
  const resolved = { ...DEFAULT_PAYLOAD_LIMITS, ...configured };
  // Align acceptance with durable persistence: validated output must survive
  // `StateStore` untruncated. Larger configured values would let the running
  // process use complete evidence while the saved checkpoint keeps a
  // shortened copy, so they are clamped here (and rejected by the config
  // schema for explicit operator feedback).
  return {
    ...resolved,
    findingBytes: Math.min(resolved.findingBytes, DURABLE_STRING_BYTES),
    decisionBytes: Math.min(resolved.decisionBytes, DURABLE_STRING_BYTES),
  };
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

/**
 * Deterministic UTF-8-safe truncation with explicit size metadata.
 * Guarantees `utf8Bytes(text) <= maxBytes` for every budget, including
 * budgets smaller than the marker itself (the marker is then fitted alone).
 */
export function boundText(value: string, maxBytes: number): BoundedText {
  const originalBytes = utf8Bytes(value);
  if (originalBytes <= maxBytes) {
    return { text: value, truncated: false, originalBytes, retainedBytes: originalBytes };
  }
  if (maxBytes <= 0) {
    return { text: "", truncated: true, originalBytes, retainedBytes: 0 };
  }
  const fitMarker = (): string => {
    const marker = truncationMarker(originalBytes, 0);
    if (utf8Bytes(marker) <= maxBytes) return marker;
    return truncateUtf8(marker, maxBytes, "");
  };
  // Reserve room for the marker, then report the retained size. The retained
  // digit width can change the marker length, so re-fit at most once.
  const guessMarkerBytes = utf8Bytes(truncationMarker(originalBytes, maxBytes));
  let head = truncateUtf8(value, Math.max(0, maxBytes - guessMarkerBytes), "");
  let retainedBytes = utf8Bytes(head);
  let marker = truncationMarker(originalBytes, retainedBytes);
  if (utf8Bytes(head) + utf8Bytes(marker) > maxBytes) {
    head = truncateUtf8(value, Math.max(0, maxBytes - utf8Bytes(marker)), "");
    retainedBytes = utf8Bytes(head);
    marker = truncationMarker(originalBytes, retainedBytes);
  }
  if (utf8Bytes(head) + utf8Bytes(marker) > maxBytes) {
    return { text: fitMarker(), truncated: true, originalBytes, retainedBytes: 0 };
  }
  return {
    text: `${head}${marker}`,
    truncated: true,
    originalBytes,
    retainedBytes,
  };
}

/** Shorten a metadata name (heading/path) deterministically with ellipsis. */
export function boundMetadataName(name: string, maxBytes: number = METADATA_NAME_MAX_BYTES): string {
  if (utf8Bytes(name) <= maxBytes) return name;
  const ellipsis = "...";
  const head = truncateUtf8(name, Math.max(0, maxBytes - utf8Bytes(ellipsis)), "");
  return `${head}${ellipsis}`;
}

/** Render a capped name list with an explicit omission count. */
export function formatCappedNameList(
  names: string[],
  maxCount: number = METADATA_NAME_MAX_COUNT,
): string {
  if (!names.length) return "none";
  const shown = names.slice(0, maxCount).map((name) => boundMetadataName(name));
  const omitted = names.length - shown.length;
  return omitted > 0 ? `${shown.join(", ")} (and ${omitted} more)` : shown.join(", ");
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
 * Metadata (headings) and body share one byte budget, so the output never
 * exceeds `maxBytes`. Callers must treat `truncated=true` as incomplete
 * evidence: policy parsing uses the full body, but write-capable work and
 * passing gates must block.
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
      preservedSections: splitMarkdownSections(body).map((section) => boundMetadataName(section.heading)),
      omittedSections: [],
    };
  }
  if (maxBytes <= 0) {
    return { text: "", truncated: true, originalBytes, retainedBytes: 0, preservedSections: [], omittedSections: splitMarkdownSections(body).map((section) => boundMetadataName(section.heading)) };
  }
  const sections = splitMarkdownSections(body);
  const rank = (heading: string): number => {
    const normalized = heading.toLowerCase();
    const index = ISSUE_SECTION_PRIORITY.indexOf(normalized as (typeof ISSUE_SECTION_PRIORITY)[number]);
    return index < 0 ? ISSUE_SECTION_PRIORITY.length : index;
  };
  const ordered = [...sections].sort((a, b) => rank(a.heading) - rank(b.heading));
  // Reserve a bounded header first; the remainder is the body budget.
  const headerProbe =
    `${PAYLOAD_MARKER_PREFIX}: issue contract original ${originalBytes} bytes exceeds ${maxBytes} bytes. ` +
    `Preserved sections: ${formatCappedNameList(ordered.map((section) => section.heading))}. ` +
    `Omitted sections: none. ` +
    `This is incomplete evidence: do not treat the issue as fully specified.]...\n\n`;
  void headerProbe;
  const preserved: Array<{ heading: string; text: string }> = [];
  const omitted: string[] = [];
  // Select sections greedily within a provisional body share; the final
  // assembly below re-budgets header and body together exactly.
  const provisionalBodyShare = Math.max(0, maxBytes - Math.min(utf8Bytes(headerProbe), maxBytes));
  let used = 0;
  for (const section of ordered) {
    const rendered = `## ${section.heading}\n${section.text}`.trimEnd();
    const size = utf8Bytes(rendered) + 2;
    if (used + size <= provisionalBodyShare) {
      preserved.push({ heading: section.heading, text: section.text });
      used += size;
    } else {
      omitted.push(section.heading);
    }
  }
  const preservedNames = preserved.map((item) => item.heading);
  const header =
    `${PAYLOAD_MARKER_PREFIX}: issue contract original ${originalBytes} bytes exceeds ${maxBytes} bytes. ` +
    `Preserved sections: ${formatCappedNameList(preservedNames)}. ` +
    `Omitted sections: ${formatCappedNameList(omitted)}. ` +
    `This is incomplete evidence: do not treat the issue as fully specified.]...\n\n`;
  const cappedHeader = boundText(header, Math.max(0, maxBytes - 64)).text;
  const bodyBudget = Math.max(0, maxBytes - utf8Bytes(cappedHeader));
  const retainedSections = sections.filter((section) =>
    preserved.some((item) => item.heading === section.heading && item.text === section.text),
  );
  const retainedBody = retainedSections
    .map((section) =>
      section.heading === "(preamble)" ? section.text : `## ${section.heading}\n${section.text}`.trimEnd(),
    )
    .join("\n\n")
    .trim();
  const boundedBody = boundText(retainedBody, bodyBudget);
  const text = `${cappedHeader}${boundedBody.text}`;
  return {
    text,
    truncated: true,
    originalBytes,
    retainedBytes: utf8Bytes(text),
    preservedSections: preservedNames.map((name) => boundMetadataName(name)),
    omittedSections: omitted.map((name) => boundMetadataName(name)),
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
 * review cannot silently pass on unseen files. Header and body share one
 * byte budget, so the output never exceeds `maxBytes`.
 */
export function boundDiff(diff: string, changedFiles: string[], maxBytes: number): BoundedDiff {
  const originalBytes = utf8Bytes(diff);
  if (originalBytes <= maxBytes) {
    return { text: diff, truncated: false, originalBytes, retainedBytes: originalBytes, changedFiles };
  }
  if (maxBytes <= 0) {
    return { text: "", truncated: true, originalBytes, retainedBytes: 0, changedFiles };
  }
  const shownFiles = changedFiles.slice(0, METADATA_NAME_MAX_COUNT).map((file) => boundMetadataName(file, 200));
  const omittedFiles = changedFiles.length - shownFiles.length;
  const fileHeader = `Changed files (${changedFiles.length}):\n${shownFiles.join("\n")}${omittedFiles > 0 ? `\n...[and ${omittedFiles} more files]...` : ""}\n\n`;
  const header =
    `${PAYLOAD_MARKER_PREFIX}: diff original ${originalBytes} bytes exceeds ${maxBytes} bytes. ` +
    `Review is incomplete: narrow the implementation scope or split the issue before review.]...\n\n${fileHeader}`;
  const cappedHeader = boundText(header, Math.max(0, maxBytes - 64)).text;
  const bodyBudget = Math.max(0, maxBytes - utf8Bytes(cappedHeader));
  const bounded = boundText(diff, bodyBudget);
  const text = `${cappedHeader}${bounded.text}`;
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
    `Preserved sections: ${formatCappedNameList(bounded.preservedSections)}; ` +
    `omitted sections: ${formatCappedNameList(bounded.omittedSections)}. ` +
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
    `Files: ${formatCappedNameList(changedFiles)}` +
    `. Narrow the implementation scope or split the issue before review. No review verdict was recorded.`
  );
}

/**
 * Blocker for a changed-file listing that overflowed its capture budget: the
 * filenames were never materialized, so the reason carries only the budget
 * plus a site-specific outcome — never filename bytes.
 */
export function changedFilesOverflowBlockReason(maxBytes: number, outcome: string): string {
  return `Changed-file list exceeds the ${maxBytes} byte capture bound during capture. ${outcome}`;
}

/**
 * Blocker for a diff that overflowed its capture budget: the full bytes were
 * never materialized, so the reason carries only the budget, the file count,
 * and the capped file list — never diff content.
 */
export function diffOverflowBlockReason(changedFiles: string[], limits: PayloadLimits): string {
  return (
    `Implementation diff exceeds the ${limits.diffBytes} byte review budget across ${changedFiles.length} file(s) during capture. ` +
    `Files: ${formatCappedNameList(changedFiles)}` +
    `. Narrow the implementation scope or split the issue before review. No review verdict was recorded.`
  );
}

function oversizedStrings(values: string[], maxBytes: number): string[] {
  return values.filter((value) => utf8Bytes(value) > maxBytes);
}

/**
 * Fail closed on oversized harness output. Acceptance limits are clamped to
 * the durable persistence ceiling, so safe evidence never needs silent
 * shortening; authoritative decisions and actionable findings must never be
 * shortened into an apparent complete result.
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
    const values = [
      ...result.evidence,
      ...result.findings.flatMap((finding) => [finding.title, finding.evidence, finding.requirement, finding.suggestedFix ?? ""]),
    ];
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

/** Bound an external blocker diagnostic independently of the durable copy. */
export function boundBlockerForGitHub(reason: string, maxBytes: number = BLOCKER_GITHUB_MAX_BYTES): BoundedText {
  return boundText(reason, maxBytes);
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
