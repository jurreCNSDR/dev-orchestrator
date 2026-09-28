import { runBoundedCommand } from "./command-runner.js";
import type { CommandSpec, CommandLimits } from "./command-runner.js";
import type { VerificationResult } from "./types.js";

export type { VerificationResult } from "./types.js";

export async function runVerification(cwd: string, commands: CommandSpec[], limits: CommandLimits = { timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 }): Promise<VerificationResult> {
  const checks: VerificationResult["checks"] = [];

  for (const command of commands) {
    try {
      const result = await runBoundedCommand(command, cwd, limits);
      const label = Array.isArray(command) ? command.join(" ") : command;
      checks.push({ command: label, passed: result.passed, output: result.output, failure: result.failure, exitCode: result.exitCode, truncated: result.truncated });
      if (!result.passed) return { passed: false, checks };
    } catch (error) {
      checks.push({
        command: Array.isArray(command) ? command.join(" ") : command,
        passed: false,
        output: error instanceof Error ? error.message : String(error)
      });
      return { passed: false, checks };
    }
  }

  return { passed: true, checks };
}
