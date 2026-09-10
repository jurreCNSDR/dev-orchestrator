#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { WorkflowRunner } from "./runner.js";
import { StateStore } from "./state.js";

async function main(): Promise<void> {
  const [command = "help", ...args] = process.argv.slice(2);
  const configPath = valueAfter(args, "--config") ?? "workflow.yml";

  if (command === "status") {
    const state = await new StateStore().load();
    console.log(state ? JSON.stringify(state, null, 2) : "No saved workflow run.");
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

    if (command === "run") await runner.runNext({ watch, pollSeconds });
    else await runner.resume({ watch, pollSeconds });
    return;
  }

  console.log(`dev-orchestrator

Commands:
  pnpm dev -- run [--watch] [--config workflow.yml]
  pnpm dev -- resume [--watch] [--config workflow.yml]
  pnpm dev -- status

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
