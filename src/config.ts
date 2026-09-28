import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { CommandSpecSchema } from "./command-runner.js";
import { MIN_OUTPUT_BYTES } from "./process.js";
import { DEFAULT_HARNESS_TIMEOUT_MS, MAX_HARNESS_TIMEOUT_MS } from "./harness.js";
import { DEFAULT_GITHUB_LIMITS, type GitHubLimits } from "./github.js";
import { DEFAULT_PAYLOAD_LIMITS, DURABLE_STRING_BYTES } from "./payloads.js";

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
  statePath: z.string().min(1).default(".dev-orchestrator/run.json"),
  backlogPath: z.string().default("docs/BACKLOG.md"),
  changelogPath: z.string().default("docs/CHANGELOG.md"),
  baseBranch: z.string().default("main"),
  /**
   * Explicit authoritative owner-decision login (issue #30). Optional so
   * existing user-owned configurations keep working: when absent the
   * repository owner segment is the decider. Organisation-owned targets
   * must set this to a human login; preflight blocks otherwise.
   */
  decisionOwner: z.string().trim().min(1).max(39).regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/, "Invalid GitHub login for decisionOwner.").optional(),
  maxReviewCycles: z.number().int().min(0).max(5).default(2),
  maxVerificationRemediations: z.number().int().min(0).max(3).default(1),
  validation: z.array(CommandSpecSchema).max(100).default([
    "pnpm lint",
    "pnpm typecheck",
    "pnpm test",
    "pnpm build"
  ]),
  workflowDefaults: z.record(z.unknown()).optional(),
  preflight: z.object({
    requiredEnv: z.array(z.string().min(1)).default(["GITHUB_TOKEN"]),
    commands: z.array(CommandSpecSchema).max(100).default(["git --version", "codex --version"])
  }).default({ requiredEnv: ["GITHUB_TOKEN"], commands: ["git --version", "codex --version"] }),
  commandLimits: z.object({
    timeoutMs: z.number().int().positive().max(600_000).default(120_000),
    maxOutputBytes: z.number().int().min(MIN_OUTPUT_BYTES).max(10 * 1024 * 1024).default(1024 * 1024)
  }).default({ timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 }),
  harnessLimits: z.object({
    timeoutMs: z.number().int().positive().max(MAX_HARNESS_TIMEOUT_MS).default(DEFAULT_HARNESS_TIMEOUT_MS)
  }).default({ timeoutMs: DEFAULT_HARNESS_TIMEOUT_MS }),
  githubLimits: z.object({
    perPage: z.number().int().min(1).max(100).default(DEFAULT_GITHUB_LIMITS.perPage),
    maxPages: z.number().int().min(1).max(10).default(DEFAULT_GITHUB_LIMITS.maxPages),
    maxRetries: z.number().int().min(0).max(5).default(DEFAULT_GITHUB_LIMITS.maxRetries),
    baseDelayMs: z.number().int().min(0).max(30_000).default(DEFAULT_GITHUB_LIMITS.baseDelayMs)
  }).default({ ...DEFAULT_GITHUB_LIMITS }),
  payloadLimits: z.object({
    issueBodyBytes: z.number().int().min(1024).max(1024 * 1024).default(DEFAULT_PAYLOAD_LIMITS.issueBodyBytes),
    diffBytes: z.number().int().min(4096).max(10 * 1024 * 1024).default(DEFAULT_PAYLOAD_LIMITS.diffBytes),
    promptBytes: z.number().int().min(8192).max(10 * 1024 * 1024).default(DEFAULT_PAYLOAD_LIMITS.promptBytes),
    // Finding/decision acceptance is clamped to the durable per-string
    // persistence ceiling: validated harness output must survive
    // `StateStore` untruncated, so larger values are rejected here instead of
    // being silently shortened on save. `resolvePayloadLimits` clamps
    // programmatic overrides the same way.
    findingBytes: z.number().int().min(1024).max(DURABLE_STRING_BYTES).default(DEFAULT_PAYLOAD_LIMITS.findingBytes),
    decisionBytes: z.number().int().min(1024).max(DURABLE_STRING_BYTES).default(DEFAULT_PAYLOAD_LIMITS.decisionBytes),
    statusBytes: z.number().int().min(1024).max(256 * 1024).default(DEFAULT_PAYLOAD_LIMITS.statusBytes),
    publicHistoryBytes: z.number().int().min(512).max(64 * 1024).default(DEFAULT_PAYLOAD_LIMITS.publicHistoryBytes)
  }).default({ ...DEFAULT_PAYLOAD_LIMITS }),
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

export type OrchestratorConfig = Omit<z.infer<typeof ConfigSchema>, "statePath" | "commandLimits" | "harnessLimits" | "githubLimits" | "payloadLimits"> & {
  statePath?: string;
  commandLimits?: { timeoutMs: number; maxOutputBytes: number };
  harnessLimits?: { timeoutMs: number };
  githubLimits?: GitHubLimits;
  payloadLimits?: {
    issueBodyBytes: number;
    diffBytes: number;
    promptBytes: number;
    findingBytes: number;
    decisionBytes: number;
    statusBytes: number;
    publicHistoryBytes: number;
  };
};

/**
 * Load and schema-validate configuration only. This deliberately performs no
 * repository/record path validation: operational entry points (`run`,
 * `resume`, `refineIssue`) normalize via `normalizeConfigPaths` before any
 * adapter runs, while read-only diagnostics (`status`) stay available with
 * an otherwise-invalid target configuration.
 */
export async function loadConfig(path = "workflow.yml"): Promise<OrchestratorConfig> {
  const raw = await readFile(resolve(path), "utf8");
  const parsed = YAML.parse(raw);
  return ConfigSchema.parse(parsed);
}

/** GitHub login shape shared by config validation and preflight diagnostics. */
export function isValidDecisionOwnerLogin(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= 39 && /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(trimmed);
}

/**
 * Authoritative owner-decision login (issue #30): explicit `decisionOwner`
 * when configured, otherwise the repository owner segment. Returns null when
 * neither yields a usable login so preflight can fail closed.
 */
export function resolveDecisionOwner(config: Pick<OrchestratorConfig, "repository" | "decisionOwner">): string | null {
  const explicit = config.decisionOwner?.trim();
  if (explicit) return explicit;
  const segment = config.repository.split("/")[0]?.trim();
  return segment ? segment : null;
}
