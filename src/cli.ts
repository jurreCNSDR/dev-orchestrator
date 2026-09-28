#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { formatResolvedPaths, normalizeConfigPaths, resolveRepositoryPaths, resolvedPathMismatch } from "./paths.js";
import { WorkflowRunner } from "./runner.js";
import { StateStore } from "./state.js";
import { parseRunArguments } from "./cli-args.js";
import { parseCorrectedSummary } from "./cli-args.js";
import { parseRefineArguments } from "./cli-args.js";
import { GitHubClient } from "./github.js";
import { CodexCliHarness, DEFAULT_HARNESS_TIMEOUT_MS } from "./harness.js";
import { refineIssue } from "./refinement.js";
import { compileIssueExecutionPolicy, formatEffectivePolicy } from "./workflow-requirements.js";
import { formatRunStatus } from "./status.js";
import { recoverLock, inspectLock } from "./lock.js";

async function main(): Promise<void> {
  const [command = "help", ...args] = process.argv.slice(2);
  const runTarget = command === "run" ? parseRunArguments(args) : undefined;
  const refineTarget = command === "refine" ? parseRefineArguments(args) : undefined;
  const configPath = valueAfter(args, "--config") ?? "workflow.yml";

  if (command === "recover-lock") {
    const config = await loadConfig(configPath);
    const store = new StateStore(config.statePath);
    const lock = await inspectLock(store.lockPath);
    if (lock.status === "absent") { console.log("No active workflow lock exists."); return; }
    if (!args.includes("--confirm")) throw new Error(`Lock exists (${JSON.stringify(lock)}). Inspect the owner and repeat with --confirm only after confirming it is no longer running.`);
    await recoverLock(store.lockPath);
    console.log(`Removed stale workflow lock ${store.lockPath}.`);
    return;
  }

  if (command === "status") {
    const store = new StateStore((await loadConfig(configPath)).statePath);
    const lock = await inspectLock(store.lockPath);
    if (lock.status !== "absent") console.error(`Workflow lock ${store.lockPath}: ${JSON.stringify(lock)}. Inspect the owner and descendants before recover-lock --confirm.`);
    const guard = await inspectLock(`${store.lockPath}.guard`);
    if (guard.status !== "absent") console.error(`Lock operation guard ${store.lockPath}.guard: ${JSON.stringify(guard)}. If stale, stop all workflow/recovery processes before manual removal.`);
    const state = await store.load();
    if (!state) {
      console.log(args.includes("--json") ? "null" : "No saved workflow run.");
      return;
    }
    // Diagnostic only: warn about configuration drift without blocking
    // output or touching state. Warnings go to stderr so --json stdout
    // stays machine-readable. Diagnostics must never break status itself.
    try {
      await warnPathDrift(configPath, state.resolvedPaths);
    } catch (error) {
      console.error(`Path warning unavailable: ${error instanceof Error ? error.message : String(error)}.`);
    }
    console.log(args.includes("--json") ? JSON.stringify(state, null, 2) : formatRunStatus(state));
    return;
  }

  if (command === "refine") {
    const config = await loadConfig(configPath);
    // Validation and the normalized summary are owned by refineIssue itself.
    await refineIssue(config, refineTarget!, {
      github: new GitHubClient(config.repository, process.env.GITHUB_TOKEN, config.githubLimits, { decisionOwner: config.decisionOwner }),
      harness: new CodexCliHarness({ timeoutMs: config.harnessLimits?.timeoutMs ?? DEFAULT_HARNESS_TIMEOUT_MS })
    });
    return;
  }

  if (command === "policy") {
    const issueNumber = parseRunArguments(args);
    if (issueNumber === undefined) throw new Error("policy requires exactly one issue number.");
    const config = await loadConfig(configPath);
    console.log(`Resolved repository paths:\n${formatResolvedPaths(await normalizeConfigPaths(config))}`);
    const issue = await new GitHubClient(config.repository, process.env.GITHUB_TOKEN, config.githubLimits, { decisionOwner: config.decisionOwner }).getIssue(issueNumber);
    const policy = compileIssueExecutionPolicy(issue.body, config);
    console.log(`Effective workflow policy for #${issue.number}:\n${formatEffectivePolicy(policy)}`);
    return;
  }

  if (["run", "resume"].includes(command)) {
    const config = await loadConfig(configPath);
    // Fail fast on repository/record boundary violations before the workflow
    // lock, preflight, or any Git/harness/finalization write. The runner
    // re-validates and prints the same normalized summary per run.
    await resolveRepositoryPaths(config);
    const runner = new WorkflowRunner(config);
    const watch = args.includes("--watch");
    const pollSeconds = Number(valueAfter(args, "--poll-seconds") ?? "30");
    if (!Number.isFinite(pollSeconds) || pollSeconds < 5) {
      throw new Error("--poll-seconds must be at least 5.");
    }
    const correctedSummary = parseCorrectedSummary(args);

    if (command === "run") {
      if (correctedSummary !== undefined) throw new Error("--corrected-summary can only be used with resume.");
      if (runTarget === undefined) await runner.runNext({ watch, pollSeconds });
      else await runner.runIssue(runTarget, { watch, pollSeconds });
    }
    else await runner.resume({ watch, pollSeconds, correctedSummary });
    return;
  }

  console.log(`dev-orchestrator

Commands:
  pnpm dev -- refine <issue> [--config workflow.yml]
  pnpm dev -- run <issue> [--watch] [--config workflow.yml]
  pnpm dev -- run --backlog [--watch] [--config workflow.yml]
  pnpm dev -- run [--watch] [--config workflow.yml]  (backwards-compatible backlog alias)
  pnpm dev -- resume [--watch] [--config workflow.yml] [--corrected-summary "..."]
  pnpm dev -- status [--json]
  pnpm dev -- recover-lock --confirm [--config workflow.yml]  (explicit stale-lock recovery)
  pnpm dev -- policy <issue> [--config workflow.yml]

Phone workflow:
  Start with --watch on a machine that can run Codex. When owner input is required,
  reply to the target GitHub issue with: /decision <answer>
`);
}

function valueAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

/**
 * Read-only drift diagnostic for `status`: never blocks output and never
 * mutates state. Warns when the current configuration no longer matches
 * the saved run (resume would reject) or cannot be resolved at all.
 */
async function warnPathDrift(
  configPath: string,
  saved: { repositoryRoot: string; backlogRel: string; changelogRel: string } | undefined
): Promise<void> {
  if (!saved?.repositoryRoot || !saved.backlogRel || !saved.changelogRel) return;
  let resolved;
  try {
    resolved = await resolveRepositoryPaths(await loadConfig(configPath));
  } catch (error) {
    console.error(`Path warning: configuration cannot be resolved (${error instanceof Error ? error.message : String(error)}). Resume will reject until it validates.`);
    return;
  }
  const mismatch = resolvedPathMismatch(resolved, saved);
  if (mismatch) {
    console.error(`Path warning: configured repository paths no longer match the saved run: ${mismatch}. Restore the creation-time configuration before resume.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode ||= 1;
});
