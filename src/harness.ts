import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess as execa } from "./process.js";
import { assertRunning } from "./execution-scope.js";
import { executionChildEnv } from "./git-env.js";
import { readBoundedFile } from "./bounded-file.js";
import { HARNESS_OUTPUT_MAX_BYTES } from "./payloads.js";
import { STATE_LIMITS } from "./state.js";
import { z } from "zod";
import type {
  ExecutionResult,
  ModelInvocationProfile,
  PlanResult,
  RefinementResult,
  ReviewResult,
  SpecialVerificationResult
} from "./types.js";

/**
 * Harness schemas bound total bytes and collection lengths before the
 * orchestrator trusts structured output: every string field carries the
 * durable per-string byte ceiling and every collection carries the durable
 * collection ceiling, so a malformed or excessive worker result cannot
 * exhaust memory after the bounded file read. Oversized-but-well-formed
 * output is additionally rejected by the payload validator against the
 * configured limits before any gate is passed.
 */
const byteCapped = (maxBytes: number = STATE_LIMITS.string) =>
  z.string().refine((value) => Buffer.byteLength(value) <= maxBytes, `String exceeds ${maxBytes} bytes`);
const cappedStrings = (maxBytes: number = STATE_LIMITS.string) =>
  z.array(byteCapped(maxBytes)).max(STATE_LIMITS.collection);

/**
 * Strict-schema wire tolerance: the Codex strict validator requires every
 * `properties` key to appear in `required`, so optional fields are emitted
 * as nullable (`type: ["T", "null"]`) on the wire. Accept that `null` here
 * and normalize to `undefined` so the validated contract is unchanged (Zod
 * remains authoritative; no validated result contains `null`).
 */
const nullToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === null ? undefined : value), schema.optional());

const DecisionSchema = z.object({
  category: z.enum(["product", "architecture", "security", "data", "billing", "infrastructure", "scope", "environment", "irreversible"]),
  question: byteCapped().pipe(z.string().min(1)),
  recommendation: byteCapped(),
  options: nullToUndefined(z.array(byteCapped()).max(20)),
  durability: z.enum(["issue-only", "durable"]),
  recordIn: nullToUndefined(z.array(byteCapped().pipe(z.string().min(1))).max(20))
});

const PlanSchema = z.object({
  status: z.enum(["READY", "NEEDS_OWNER"]),
  plan: cappedStrings(),
  affectedAreas: cappedStrings(),
  risks: cappedStrings(),
  verificationPlan: cappedStrings(),
  decision: nullToUndefined(DecisionSchema)
}).superRefine((value, ctx) => {
  if (value.status === "NEEDS_OWNER" && !value.decision) {
    ctx.addIssue({ code: "custom", message: "NEEDS_OWNER requires decision" });
  }
});

const FindingSchema = z.object({
  severity: z.enum(["BLOCKER", "DEFECT", "FOLLOW_UP"]),
  title: byteCapped(),
  evidence: byteCapped(),
  requirement: byteCapped(),
  suggestedFix: nullToUndefined(byteCapped()),
  material: nullToUndefined(z.boolean())
});

const ReviewSchema = z.object({
  verdict: z.enum(["PASS", "FAIL"]),
  findings: z.array(FindingSchema).max(STATE_LIMITS.collection)
});

const ExecutionSchema = z.object({
  status: z.enum(["COMPLETED", "NEEDS_OWNER", "BLOCKED"]),
  summary: byteCapped(),
  validation: cappedStrings(),
  risks: cappedStrings(),
  decision: nullToUndefined(DecisionSchema),
  scopeChange: nullToUndefined(z.object({
    reason: byteCapped(),
    requiredChange: byteCapped(),
    recommendation: byteCapped()
  }))
}).superRefine((value, ctx) => {
  if (value.status === "NEEDS_OWNER" && !value.decision) {
    ctx.addIssue({ code: "custom", message: "NEEDS_OWNER requires decision" });
  }
});

const SpecialVerificationSchema = z.object({
  kind: z.enum(["browser", "migration", "external-service"]),
  passed: z.boolean(),
  evidence: cappedStrings(),
  findings: z.array(FindingSchema).max(STATE_LIMITS.collection)
});

const RefinementSchema = z.object({
  status: z.enum(["READY", "NEEDS_OWNER", "SPLIT_RECOMMENDED"]),
  proposedBody: z.string().min(1).refine((value) => Buffer.byteLength(value) <= 256 * 1024, "Proposed body exceeds 262144 bytes"),
  questions: z.array(z.object({ question: byteCapped().pipe(z.string().min(1)), recommendation: byteCapped().pipe(z.string().min(1)) })).max(STATE_LIMITS.collection),
  evidence: z.array(byteCapped().pipe(z.string().min(1))).max(STATE_LIMITS.collection),
  splitRecommendation: nullToUndefined(z.object({
    rationale: byteCapped().pipe(z.string().min(1)),
    proposedSlices: z.array(byteCapped().pipe(z.string().min(1))).min(1).max(STATE_LIMITS.collection),
    prerequisites: nullToUndefined(z.array(byteCapped().pipe(z.string().min(1))).max(STATE_LIMITS.collection))
  }))
}).superRefine((value, ctx) => {
  const requiredSections = [
    "Phase", "Goal", "Why now", "Relevant repo docs", "Acceptance criteria",
    "Out of scope", "Dependencies / blocked by", "Risk", "Verification requirements",
    "Workflow requirements"
  ];
  for (const section of requiredSections) {
    if (!new RegExp(`^#{1,6}\\s*${section.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}(?:\\s|$)`, "im").test(value.proposedBody)) {
      ctx.addIssue({ code: "custom", message: `proposedBody is missing required section: ${section}`, path: ["proposedBody"] });
    }
  }
  if (value.status === "SPLIT_RECOMMENDED" && !value.splitRecommendation) {
    ctx.addIssue({ code: "custom", message: "SPLIT_RECOMMENDED requires splitRecommendation" });
  }
});

export function validateRefinementResult(value: unknown): RefinementResult {
  return RefinementSchema.parse(value);
}

/** Default bound for every coding-harness invocation (#27). Generous for
 * real planning/implementation work; a hung or input-waiting worker blocks
 * instead of stalling the run (and the active-run lock) forever. */
export const DEFAULT_HARNESS_TIMEOUT_MS = 1_800_000;

/** Maximum configurable harness timeout (#27). */
export const MAX_HARNESS_TIMEOUT_MS = 3_600_000;

/**
 * Thrown when a harness subprocess exceeds its time bound.
 * The runner converts this into a clean BLOCKED handoff for read-only
 * stages, or into the rejected-write path for write-capable stages, so the
 * durable pre-call SHA boundary is recorded. No result is accepted and no
 * gate is passed. Process-group termination is owned by `runProcess`: an
 * unconfirmed termination retains the workflow lock exactly as today via
 * the execution scope.
 */
export class HarnessTimeoutError extends Error {
  constructor(
    public readonly stage: string,
    public readonly timeoutMs: number,
  ) {
    super(
      `Harness ${stage} timed out after ${timeoutMs}ms. ` +
        `No result was accepted and no gate was passed.`,
    );
    this.name = "HarnessTimeoutError";
  }
}

/**
 * Thrown when a harness output file exceeds the bounded read ceiling.
 * The runner converts this into an actionable BLOCKED handoff (with
 * ambiguous-write recovery for write-capable stages) instead of letting an
 * excessive worker result exhaust memory during read/parse.
 */
export class HarnessOutputOverflowError extends Error {
  constructor(
    public readonly stage: string,
    maxBytes: number,
  ) {
    super(
      `Harness ${stage} output exceeds the ${maxBytes} byte structured-output budget. ` +
        `Narrow the issue scope or split the issue, then retry. No result was accepted and no gate was passed.`,
    );
    this.name = "HarnessOutputOverflowError";
  }
}

/**
 * Thrown when harness output is not valid JSON.
 * The runner converts this into the structured-output rejection path (with
 * ambiguous-write recovery for write-capable stages) instead of letting a
 * SyntaxError escape and leave a FIXING checkpoint with pending findings.
 */
export class HarnessOutputParseError extends Error {
  constructor(
    public readonly stage: string,
    message = `Harness ${stage} output is not valid JSON. No result was accepted and no gate was passed.`,
  ) {
    super(message);
    this.name = "HarnessOutputParseError";
  }
}

/**
 * Thrown when a harness output file is missing or unreadable.
 * Classified at the output-file read boundary only: it never wraps
 * arbitrary ENOENT/permission failures from the harness executable, working
 * directory, or other resources. The runner converts this into a plain
 * BLOCKED handoff (an owner-accepted exception to ambiguous-write handling)
 * instead of guessing about partial writes.
 */
export class HarnessOutputMissingError extends Error {
  constructor(
    public readonly stage: string,
    message = `Harness ${stage} output file is missing or unreadable. No result was accepted and no gate was passed.`,
  ) {
    super(message);
    this.name = "HarnessOutputMissingError";
  }
}

/** Bounded read of a harness output file; overflow throws before parsing. */
export async function readHarnessOutput(outputPath: string, stage: string): Promise<string> {
  try {
    const { data } = await readBoundedFile(outputPath, HARNESS_OUTPUT_MAX_BYTES);
    return data.toString("utf8");
  } catch (error) {
    if (error instanceof Error && /exceeds .* bytes/.test(error.message)) {
      throw new HarnessOutputOverflowError(stage, HARNESS_OUTPUT_MAX_BYTES);
    }
    if (error instanceof HarnessOutputOverflowError) throw error;
    throw new HarnessOutputMissingError(
      stage,
      `Harness ${stage} output file is missing or unreadable (${error instanceof Error ? error.message : String(error)}). No result was accepted and no gate was passed.`,
    );
  }
}

/** Parse a bounded harness output string; malformed JSON becomes a rejection. */
export function parseHarnessOutput(raw: string, stage: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new HarnessOutputParseError(
      stage,
      `Harness ${stage} output is not valid JSON (${error instanceof Error ? error.message : String(error)}). No result was accepted and no gate was passed.`,
    );
  }
}

export type HarnessStage = "refine" | "plan" | "implement" | "review" | "remediate" | "verify";

/** Stage-schema validation behind one entry point so overflow, malformed
 * output and collection-limit failures share the same bounded path. */
export function validateStageOutput(stage: HarnessStage, value: unknown): unknown {
  switch (stage) {
    case "refine": return RefinementSchema.parse(value);
    case "plan": return PlanSchema.parse(value);
    case "implement":
    case "remediate": return ExecutionSchema.parse(value);
    case "review": return ReviewSchema.parse(value);
    case "verify": return SpecialVerificationSchema.parse(value);
  }
}

type Schema = z.ZodTypeAny;
type SandboxMode = "read-only" | "workspace-write";

export interface CodingHarness {
  refine(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<RefinementResult>;
  plan(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<PlanResult>;
  implement(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ExecutionResult>;
  review(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ReviewResult>;
  remediate(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ExecutionResult>;
  verify(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<SpecialVerificationResult>;
}

export class CodexCliHarness implements CodingHarness {
  constructor(private readonly options: { timeoutMs?: number } = {}) {}

  async refine(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<RefinementResult> {
    return this.runStructured(cwd, prompt, RefinementSchema, "read-only", profile, "refine") as Promise<RefinementResult>;
  }

  async plan(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<PlanResult> {
    return this.runStructured(cwd, prompt, PlanSchema, "read-only", profile, "plan") as Promise<PlanResult>;
  }

  async implement(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ExecutionResult> {
    return this.runStructured(cwd, prompt, ExecutionSchema, "workspace-write", profile, "implement") as Promise<ExecutionResult>;
  }

  async review(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ReviewResult> {
    return this.runStructured(cwd, prompt, ReviewSchema, "read-only", profile, "review") as Promise<ReviewResult>;
  }

  async remediate(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ExecutionResult> {
    return this.runStructured(cwd, prompt, ExecutionSchema, "workspace-write", profile, "remediate") as Promise<ExecutionResult>;
  }

  async verify(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<SpecialVerificationResult> {
    // Browser/migration tooling may need to write caches or test artifacts. The
    // orchestrator checks the tracked diff after verification and never authorizes
    // the verifier to change implementation scope.
    return this.runStructured(cwd, prompt, SpecialVerificationSchema, "workspace-write", profile, "verify") as Promise<SpecialVerificationResult>;
  }

  private async runStructured(
    cwd: string,
    prompt: string,
    schema: Schema,
    sandbox: SandboxMode,
    profile: ModelInvocationProfile,
    stage: HarnessStage
  ): Promise<unknown> {
    assertRunning();
    const dir = await mkdtemp(join(tmpdir(), "dev-orchestrator-"));
    const schemaPath = join(dir, "schema.json");
    const outputPath = join(dir, "output.json");

    try {
      await writeFile(schemaPath, JSON.stringify(strictOutputSchemaForStage(stage)), "utf8");
      const args = ["exec", "--sandbox", sandbox];
      if (profile.model) args.push("--model", profile.model);
      args.push("-c", `model_reasoning_effort="${profile.reasoningEffort}"`);
      args.push("--output-schema", schemaPath, "--output-last-message", outputPath, prompt);

      // Bound the least predictable subprocess in the system (#27). Preflight
      // and deterministic verification are strictly bounded; the harness must
      // be too, or a hung worker stalls the run while holding the lock.
      const timeoutMs = this.options.timeoutMs ?? DEFAULT_HARNESS_TIMEOUT_MS;
      // The harness can execute worktree code. Withhold control-plane
      // credentials as well as poisoned repository-selection overrides.
      try {
        await execa("codex", args, { cwd, stdio: "inherit", env: executionChildEnv(), timeoutMs });
      } catch (error) {
        if (error instanceof Error && /failed \((timeout|termination-unconfirmed)\)/.test(error.message)) {
          throw new HarnessTimeoutError(stage, timeoutMs);
        }
        throw error;
      }
      assertRunning();
      // Bounded read before parsing: an excessive worker result becomes an
      // actionable overflow failure instead of unbounded memory use.
      // Malformed JSON becomes a parse rejection so write-capable stages
      // enter ambiguous-write recovery instead of escaping as SyntaxError.
      const raw = await readHarnessOutput(outputPath, stage);
      return schema.parse(parseHarnessOutput(raw, stage));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

// Strict-schema wire format for `codex exec --output-schema`.
// Verified against codex-cli 0.156.1 (see preflight `codex --version` note in
// workflow.example.yml): the API requires `additionalProperties: false` on
// every object and every `properties` key in `required`. Optional workflow
// fields are therefore emitted as nullable (`type: ["T", "null"]`) and still
// required. Zod above remains the authoritative runtime validator and
// normalizes wire `null` back to `undefined`; no validated contract changes.
const strictString = { type: "string" } as const;
const strictStringArray = { type: "array", items: { type: "string" } } as const;
const nullableString = { type: ["string", "null"] } as const;
const nullableStringArray = { type: ["array", "null"], items: { type: "string" } } as const;
const nullableBoolean = { type: ["boolean", "null"] } as const;

const strictDecisionWire = {
  type: ["object", "null"],
  properties: {
    category: {
      type: "string",
      enum: ["product", "architecture", "security", "data", "billing", "infrastructure", "scope", "environment", "irreversible"]
    },
    question: strictString,
    recommendation: strictString,
    options: nullableStringArray,
    durability: { type: "string", enum: ["issue-only", "durable"] },
    recordIn: nullableStringArray
  },
  required: ["category", "question", "recommendation", "options", "durability", "recordIn"],
  additionalProperties: false
} as const;

const strictFindingWire = {
  type: "object",
  properties: {
    severity: { type: "string", enum: ["BLOCKER", "DEFECT", "FOLLOW_UP"] },
    title: strictString,
    evidence: strictString,
    requirement: strictString,
    suggestedFix: nullableString,
    material: nullableBoolean
  },
  required: ["severity", "title", "evidence", "requirement", "suggestedFix", "material"],
  additionalProperties: false
} as const;

const strictScopeChangeWire = {
  type: ["object", "null"],
  properties: {
    reason: strictString,
    requiredChange: strictString,
    recommendation: strictString
  },
  required: ["reason", "requiredChange", "recommendation"],
  additionalProperties: false
} as const;

const strictSplitRecommendationWire = {
  type: ["object", "null"],
  properties: {
    rationale: strictString,
    proposedSlices: strictStringArray,
    prerequisites: nullableStringArray
  },
  required: ["rationale", "proposedSlices", "prerequisites"],
  additionalProperties: false
} as const;

const strictQuestionWire = {
  type: "object",
  properties: {
    question: strictString,
    recommendation: strictString
  },
  required: ["question", "recommendation"],
  additionalProperties: false
} as const;

const STRICT_STAGE_SCHEMAS = {
  plan: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["READY", "NEEDS_OWNER"] },
      plan: strictStringArray,
      affectedAreas: strictStringArray,
      risks: strictStringArray,
      verificationPlan: strictStringArray,
      decision: strictDecisionWire
    },
    required: ["status", "plan", "affectedAreas", "risks", "verificationPlan", "decision"],
    additionalProperties: false
  },
  implement: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["COMPLETED", "NEEDS_OWNER", "BLOCKED"] },
      summary: strictString,
      validation: strictStringArray,
      risks: strictStringArray,
      decision: strictDecisionWire,
      scopeChange: strictScopeChangeWire
    },
    required: ["status", "summary", "validation", "risks", "decision", "scopeChange"],
    additionalProperties: false
  },
  remediate: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["COMPLETED", "NEEDS_OWNER", "BLOCKED"] },
      summary: strictString,
      validation: strictStringArray,
      risks: strictStringArray,
      decision: strictDecisionWire,
      scopeChange: strictScopeChangeWire
    },
    required: ["status", "summary", "validation", "risks", "decision", "scopeChange"],
    additionalProperties: false
  },
  review: {
    type: "object",
    properties: {
      verdict: { type: "string", enum: ["PASS", "FAIL"] },
      findings: { type: "array", items: strictFindingWire }
    },
    required: ["verdict", "findings"],
    additionalProperties: false
  },
  verify: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["browser", "migration", "external-service"] },
      passed: { type: "boolean" },
      evidence: strictStringArray,
      findings: { type: "array", items: strictFindingWire }
    },
    required: ["kind", "passed", "evidence", "findings"],
    additionalProperties: false
  },
  refine: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["READY", "NEEDS_OWNER", "SPLIT_RECOMMENDED"] },
      proposedBody: strictString,
      questions: { type: "array", items: strictQuestionWire },
      evidence: strictStringArray,
      splitRecommendation: strictSplitRecommendationWire
    },
    required: ["status", "proposedBody", "questions", "evidence", "splitRecommendation"],
    additionalProperties: false
  }
} as const;

/** Strict wire schema emitted to `--output-schema` for a harness stage. */
export function strictOutputSchemaForStage(stage: HarnessStage): unknown {
  return STRICT_STAGE_SCHEMAS[stage];
}
