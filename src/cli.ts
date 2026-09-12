#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { WorkflowRunner } from "./runner.js";
import { StateStore } from "./state.js";
import { parseRunArguments } from "./cli-args.js";
import { parseRefineArguments } from "./cli-args.js";
import { GitHubClient } from "./github.js";
import { CodexCliHarness } from "./harness.js";
import { refineIssue } from "./refinement.js";
import { compileIssueExecutionPolicy, formatEffectivePolicy } from "./workflow-requirements.js";
import { formatRunStatus } from "./status.js";

async function main(): Promise<void> {
  const [command = "help", ...args] = process.argv.slice(2);
  const runTarget = command === "run" ? parseRunArguments(args) : undefined;
  const refineTarget = command === "refine" ? parseRefineArguments(args) : undefined;
  const configPath = valueAfter(args, "--config") ?? "workflow.yml";

  if (command === "status") {
    const state = await new StateStore().load();
    if (!state) {
      console.log("No saved workflow run.");
      return;
    }
    console.log(args.includes("--json") ? JSON.stringify(state, null, 2) : formatRunStatus(state));
    return;
  }

  if (command === "refine") {
    const config = await loadConfig(configPath);
    await refineIssue(config, refineTarget!, {
      github: new GitHubClient(config.repository),
      harness: new CodexCliHarness()
    });
    return;
  }

  if (command === "policy") {
    const issueNumber = parseRunArguments(args);
    if (issueNumber === undefined) throw new Error("policy requires exactly one issue number.");
    const config = await loadConfig(configPath);
    const issue = await new GitHubClient(config.repository).getIssue(issueNumber);
    const policy = compileIssueExecutionPolicy(issue.body, config);
    console.log(`Effective workflow policy for #${issue.number}:\n${formatEffectivePolicy(policy)}`);
    return;
  }

  if (["run", "resume"].includes(command)) {
    const config = await loadConfig(configPath);
    const runner = new WorkflowRunner(config);
    const watch = args.includes("--watch");
    const pollSeconds = Number(valueAfter(args, "--poll-seconds") ?? "30");
    if (!Number.isFinite(pollSeconds) || pollSeconds < 5) {
      throw new Error("--poll-seconds must be at least 5.");
    }

    if (command === "run") {
      if (runTarget === undefined) await runner.runNext({ watch, pollSeconds });
      else await runner.runIssue(runTarget, { watch, pollSeconds });
    }
    else await runner.resume({ watch, pollSeconds });
    return;
  }

  console.log(`dev-orchestrator

Commands:
  pnpm dev -- refine <issue> [--config workflow.yml]
  pnpm dev -- run <issue> [--watch] [--config workflow.yml]
  pnpm dev -- run --backlog [--watch] [--config workflow.yml]
  pnpm dev -- run [--watch] [--config workflow.yml]  (backwards-compatible backlog alias)
  pnpm dev -- resume [--watch] [--config workflow.yml]
  pnpm dev -- status [--json]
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

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
