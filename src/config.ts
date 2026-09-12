import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";

const ReasoningEffort = z.enum(["none", "low", "medium", "high", "xhigh", "max"]);
const BudgetClass = z.enum(["economy", "balanced", "coding", "premium", "critical"]);
const ModelRole = z.enum([
  "plan",
  "implement",
  "remediate",
  "independent-review",
  "security-review",
  "browser-verification",
  "migration-verification",
  "external-service-verification",
  "refine"
]);

const ConfigSchema = z.object({
  repository: z.string().min(3),
  repositoryPath: z.string().min(1),
  backlogPath: z.string().default("docs/BACKLOG.md"),
  changelogPath: z.string().default("docs/CHANGELOG.md"),
  baseBranch: z.string().default("main"),
  maxReviewCycles: z.number().int().min(0).max(5).default(2),
  maxVerificationRemediations: z.number().int().min(0).max(3).default(1),
  validation: z.array(z.string().min(1)).default([
    "pnpm lint",
    "pnpm typecheck",
    "pnpm test",
    "pnpm build"
  ]),
  workflowDefaults: z.record(z.unknown()).optional(),
  preflight: z.object({
    requiredEnv: z.array(z.string().min(1)).default(["GITHUB_TOKEN"]),
    commands: z.array(z.string().min(1)).default(["git --version", "codex --version"])
  }).default({ requiredEnv: ["GITHUB_TOKEN"], commands: ["git --version", "codex --version"] }),
  modelPolicy: z.object({
    roleBudgets: z.record(ModelRole, BudgetClass).optional(),
    budgets: z.record(
      BudgetClass,
      z.object({
        model: z.string().min(1).optional(),
        reasoningEffort: ReasoningEffort.optional()
      })
    ).optional()
  }).default({})
});

export type OrchestratorConfig = z.infer<typeof ConfigSchema>;

export async function loadConfig(path = "workflow.yml"): Promise<OrchestratorConfig> {
  const raw = await readFile(resolve(path), "utf8");
  const parsed = YAML.parse(raw);
  return ConfigSchema.parse(parsed);
}
