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
type SandboxMode = "read-only" | "workspace-write";

type JsonSchema = Record<string, unknown>;

export interface CodingHarness {
  plan(cwd: string, prompt: string): Promise<PlanResult>;
  implement(cwd: string, prompt: string): Promise<ExecutionResult>;
  review(cwd: string, prompt: string): Promise<ReviewResult>;
  remediate(cwd: string, prompt: string): Promise<ExecutionResult>;
}

export class CodexCliHarness implements CodingHarness {
  async plan(cwd: string, prompt: string): Promise<PlanResult> {
    return this.runStructured(cwd, prompt, PlanSchema, planJsonSchema, "read-only") as Promise<PlanResult>;
  }

  async implement(cwd: string, prompt: string): Promise<ExecutionResult> {
    return this.runStructured(cwd, prompt, ExecutionSchema, executionJsonSchema, "workspace-write") as Promise<ExecutionResult>;
  }

  async review(cwd: string, prompt: string): Promise<ReviewResult> {
    return this.runStructured(cwd, prompt, ReviewSchema, reviewJsonSchema, "read-only") as Promise<ReviewResult>;
  }

  async remediate(cwd: string, prompt: string): Promise<ExecutionResult> {
    return this.runStructured(cwd, prompt, ExecutionSchema, executionJsonSchema, "workspace-write") as Promise<ExecutionResult>;
  }

  private async runStructured(
    cwd: string,
    prompt: string,
    schema: Schema,
    outputSchema: JsonSchema,
    sandbox: SandboxMode
  ): Promise<unknown> {
    const dir = await mkdtemp(join(tmpdir(), "dev-orchestrator-"));
    const schemaPath = join(dir, "schema.json");
    const outputPath = join(dir, "output.json");

    try {
      await writeFile(schemaPath, JSON.stringify(outputSchema), "utf8");
      await execa(
        "codex",
        [
          "exec",
          "--sandbox",
          sandbox,
          "--output-schema",
          schemaPath,
          "--output-last-message",
          outputPath,
          prompt
        ],
        { cwd, stdio: "inherit" }
      );
      const raw = await readFile(outputPath, "utf8");
      return schema.parse(JSON.parse(raw));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

const stringArray = { type: "array", items: { type: "string" } };

const planJsonSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["status", "plan", "affectedAreas", "risks"],
  properties: {
    status: { type: "string", enum: ["READY", "NEEDS_OWNER"] },
    plan: stringArray,
    affectedAreas: stringArray,
    risks: stringArray,
    decision: {
      type: "object",
      additionalProperties: false,
      required: ["category", "question", "recommendation"],
      properties: {
        category: {
          type: "string",
          enum: ["product", "architecture", "security", "data", "billing", "infrastructure", "irreversible"]
        },
        question: { type: "string" },
        recommendation: { type: "string" },
        options: stringArray
      }
    }
  }
};

const executionJsonSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "validation", "risks"],
  properties: {
    summary: { type: "string" },
    validation: stringArray,
    risks: stringArray
  }
};

const reviewJsonSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "findings"],
  properties: {
    verdict: { type: "string", enum: ["PASS", "FAIL"] },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "title", "evidence", "requirement"],
        properties: {
          severity: { type: "string", enum: ["BLOCKER", "DEFECT", "FOLLOW_UP"] },
          title: { type: "string" },
          evidence: { type: "string" },
          requirement: { type: "string" },
          suggestedFix: { type: "string" }
        }
      }
    }
  }
};
