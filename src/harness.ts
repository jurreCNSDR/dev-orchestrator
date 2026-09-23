import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess as execa } from "./process.js";
import { assertRunning } from "./execution-scope.js";
import { executionGitEnv } from "./git-env.js";
import { z } from "zod";
import type {
  ExecutionResult,
  ModelInvocationProfile,
  PlanResult,
  RefinementResult,
  ReviewResult,
  SpecialVerificationResult
} from "./types.js";

const DecisionSchema = z.object({
  category: z.enum(["product", "architecture", "security", "data", "billing", "infrastructure", "scope", "environment", "irreversible"]),
  question: z.string(),
  recommendation: z.string(),
  options: z.array(z.string()).optional(),
  durability: z.enum(["issue-only", "durable"]),
  recordIn: z.array(z.string()).optional()
});

const PlanSchema = z.object({
  status: z.enum(["READY", "NEEDS_OWNER"]),
  plan: z.array(z.string()),
  affectedAreas: z.array(z.string()),
  risks: z.array(z.string()),
  verificationPlan: z.array(z.string()),
  decision: DecisionSchema.optional()
}).superRefine((value, ctx) => {
  if (value.status === "NEEDS_OWNER" && !value.decision) {
    ctx.addIssue({ code: "custom", message: "NEEDS_OWNER requires decision" });
  }
});

const FindingSchema = z.object({
  severity: z.enum(["BLOCKER", "DEFECT", "FOLLOW_UP"]),
  title: z.string(),
  evidence: z.string(),
  requirement: z.string(),
  suggestedFix: z.string().optional(),
  material: z.boolean().optional()
});

const ReviewSchema = z.object({
  verdict: z.enum(["PASS", "FAIL"]),
  findings: z.array(FindingSchema)
});

const ExecutionSchema = z.object({
  status: z.enum(["COMPLETED", "NEEDS_OWNER", "BLOCKED"]),
  summary: z.string(),
  validation: z.array(z.string()),
  risks: z.array(z.string()),
  decision: DecisionSchema.optional(),
  scopeChange: z.object({
    reason: z.string(),
    requiredChange: z.string(),
    recommendation: z.string()
  }).optional()
}).superRefine((value, ctx) => {
  if (value.status === "NEEDS_OWNER" && !value.decision) {
    ctx.addIssue({ code: "custom", message: "NEEDS_OWNER requires decision" });
  }
});

const SpecialVerificationSchema = z.object({
  kind: z.enum(["browser", "migration", "external-service"]),
  passed: z.boolean(),
  evidence: z.array(z.string()),
  findings: z.array(FindingSchema)
});

const RefinementSchema = z.object({
  status: z.enum(["READY", "NEEDS_OWNER", "SPLIT_RECOMMENDED"]),
  proposedBody: z.string().min(1),
  questions: z.array(z.object({ question: z.string().min(1), recommendation: z.string().min(1) })),
  evidence: z.array(z.string().min(1)),
  splitRecommendation: z.object({
    rationale: z.string().min(1),
    proposedSlices: z.array(z.string().min(1)).min(1),
    prerequisites: z.array(z.string().min(1)).optional()
  }).optional()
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
  async refine(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<RefinementResult> {
    return this.runStructured(cwd, prompt, RefinementSchema, "read-only", profile) as Promise<RefinementResult>;
  }

  async plan(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<PlanResult> {
    return this.runStructured(cwd, prompt, PlanSchema, "read-only", profile) as Promise<PlanResult>;
  }

  async implement(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ExecutionResult> {
    return this.runStructured(cwd, prompt, ExecutionSchema, "workspace-write", profile) as Promise<ExecutionResult>;
  }

  async review(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ReviewResult> {
    return this.runStructured(cwd, prompt, ReviewSchema, "read-only", profile) as Promise<ReviewResult>;
  }

  async remediate(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<ExecutionResult> {
    return this.runStructured(cwd, prompt, ExecutionSchema, "workspace-write", profile) as Promise<ExecutionResult>;
  }

  async verify(cwd: string, prompt: string, profile: ModelInvocationProfile): Promise<SpecialVerificationResult> {
    // Browser/migration tooling may need to write caches or test artifacts. The
    // orchestrator checks the tracked diff after verification and never authorizes
    // the verifier to change implementation scope.
    return this.runStructured(cwd, prompt, SpecialVerificationSchema, "workspace-write", profile) as Promise<SpecialVerificationResult>;
  }

  private async runStructured(
    cwd: string,
    prompt: string,
    schema: Schema,
    sandbox: SandboxMode,
    profile: ModelInvocationProfile
  ): Promise<unknown> {
    assertRunning();
    const dir = await mkdtemp(join(tmpdir(), "dev-orchestrator-"));
    const schemaPath = join(dir, "schema.json");
    const outputPath = join(dir, "output.json");

    try {
      await writeFile(schemaPath, JSON.stringify(outputEnvelopeSchema), "utf8");
      const args = ["exec", "--sandbox", sandbox];
      if (profile.model) args.push("--model", profile.model);
      args.push("-c", `model_reasoning_effort="${profile.reasoningEffort}"`);
      args.push("--output-schema", schemaPath, "--output-last-message", outputPath, prompt);

      // The harness operates inside the validated worktree, but it must not
      // inherit repository-selection overrides from the operator environment:
      // any Git subprocess it spawns would otherwise observe a different
      // repository. Identity/transport configuration is retained.
      await execa("codex", args, { cwd, stdio: "inherit", env: executionGitEnv() });
      assertRunning();
      const raw = await readFile(outputPath, "utf8");
      return schema.parse(JSON.parse(raw));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

// Codex enforces a JSON object envelope; Zod remains the authoritative runtime
// validator for each workflow stage. This keeps V1 independent of a schema
// conversion package while still rejecting malformed stage outputs.
const outputEnvelopeSchema = {
  type: "object",
  additionalProperties: true
};
