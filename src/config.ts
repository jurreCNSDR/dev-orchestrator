import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";

const ConfigSchema = z.object({
  repository: z.string().min(3),
  repositoryPath: z.string().min(1),
  backlogPath: z.string().default("docs/BACKLOG.md"),
  changelogPath: z.string().default("docs/CHANGELOG.md"),
  baseBranch: z.string().default("main"),
  maxReviewCycles: z.number().int().min(1).max(5).default(2),
  validation: z.array(z.string().min(1)).default([
    "pnpm lint",
    "pnpm typecheck",
    "pnpm test",
    "pnpm build"
  ])
});

export type OrchestratorConfig = z.infer<typeof ConfigSchema>;

export async function loadConfig(path = "workflow.yml"): Promise<OrchestratorConfig> {
  const raw = await readFile(resolve(path), "utf8");
  const parsed = YAML.parse(raw);
  return ConfigSchema.parse(parsed);
}
