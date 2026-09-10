import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { z } from "zod";
import type { ExecutionResult, PlanResult, ReviewResult } from "./types.js";

const PlanSchema = z.object({
  status: z.enum(["READY", "NEEDS_OWNER"]),
  plan: z.array(z.string()),
  affectedAreas: z.array(z.string()),
  risks: z.array(z.string()),
  decision: z.object({
    category: z.enum(["product", "architecture", "security", "data", "billing", "infrastructure", "irreversible"]),
    question: z.string(),
    recommendation: z.string(),
    options: z.array(z.string()).optional()
  }).optional()
}).superRefine((value, ctx) => {
  if (value.status === "NEEDS_OWNER" && !value.decision) {
    ctx.addIssue({ code: "custom", message: "NEEDS_OWNER requires decision" });
  }
});

const ReviewSchema = z.object({
  verdict: z.enum(["PASS", "FAIL"]),
  findings: z.array(z.object({
    severity: z.enum(["BLOCKER", "DEFECT", "FOLLOW_UP"]),
    title: z.string(),
    evidence: z.string(),
    requirement: z.string(),
    suggestedFix: z.string().optional()
  }))
});

const ExecutionSchema = z.object({
  summary: z.string(),
  validation: z.array(z.string()),
  risks: z.array(z.string())
});

type Schema = z.ZodTypeAny;

export interface CodingHarness {
  plan(cwd: string, prompt: string): Promise<PlanResult>;
  implement(cwd: string, prompt: string): Promise<ExecutionResult>;
  review(cwd: string, prompt: string): Promise<ReviewResult>;
  remediate(cwd: string, prompt: string): Promise<ExecutionResult>;
}

export class CodexCliHarness implements CodingHarness {
  async plan(cwd: string, prompt: string): Promise<PlanResult> {
    return this.runStructured(cwd, prompt, PlanSchema) as Promise<PlanResult>;
  }

  async implement(cwd: string, prompt: string): Promise<ExecutionResult> {
    return this.runStructured(cwd, prompt, ExecutionSchema) as Promise<ExecutionResult>;
  }

  async review(cwd: string, prompt: string): Promise<ReviewResult> {
    return this.runStructured(cwd, prompt, ReviewSchema) as Promise<ReviewResult>;
  }

  async remediate(cwd: string, prompt: string): Promise<ExecutionResult> {
    return this.runStructured(cwd, prompt, ExecutionSchema) as Promise<ExecutionResult>;
  }

  private async runStructured(cwd: string, prompt: string, schema: Schema): Promise<unknown> {
    const dir = await mkdtemp(join(tmpdir(), "dev-orchestrator-"));
    const schemaPath = join(dir, "schema.json");
    const outputPath = join(dir, "output.json");

    try {
      await writeFile(schemaPath, JSON.stringify(zodToJsonSchema(schema)), "utf8");
      await execa(
        "codex",
        ["exec", "--output-schema", schemaPath, "--output-last-message", outputPath, prompt],
        { cwd, stdio: "inherit" }
      );
      const raw = await readFile(outputPath, "utf8");
      return schema.parse(JSON.parse(raw));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

// Deliberately tiny converter for the schemas used by this project. Replace with a
// dedicated dependency only if the schema surface grows.
function zodToJsonSchema(_schema: Schema): object {
  // Codex output-schema accepts standard JSON Schema. For V1 we keep the output
  // envelope permissive here and enforce the real contract with Zod after execution.
  return { type: "object", additionalProperties: true };
}
