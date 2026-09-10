import { execaCommand } from "execa";
import type { VerificationResult } from "./types.js";

export type { VerificationResult } from "./types.js";

export async function runVerification(cwd: string, commands: string[]): Promise<VerificationResult> {
  const checks: VerificationResult["checks"] = [];

  for (const command of commands) {
    try {
      const result = await execaCommand(command, { cwd, all: true });
      checks.push({ command, passed: true, output: result.all ?? "" });
    } catch (error) {
      const failed = error as { all?: string; shortMessage?: string };
      checks.push({
        command,
        passed: false,
        output: failed.all ?? failed.shortMessage ?? String(error)
      });
      return { passed: false, checks };
    }
  }

  return { passed: true, checks };
}
