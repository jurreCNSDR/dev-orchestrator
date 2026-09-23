import { parseCommandString } from "execa";
import { z } from "zod";
import { runProcess } from "./process.js";
import { executionGitEnv } from "./git-env.js";
import type { CommandFailure } from "./process.js";

const argument = z.string().refine((value) => Buffer.byteLength(value) <= 16_000, "Command argument exceeds 16000 bytes");
export const CommandSpecSchema = z.union([argument.pipe(z.string().min(1)), z.tuple([argument.pipe(z.string().min(1))]).rest(argument).refine((args) => args.length <= 100, "Too many command arguments")]);
export type CommandSpec = string | string[];
export interface CommandLimits { timeoutMs: number; maxOutputBytes: number }
export interface BoundedCommandResult { passed: boolean; output: string; timedOut: boolean; truncated: boolean; exitCode?: number; failure?: CommandFailure }

export async function runBoundedCommand(command: CommandSpec, cwd: string, limits: CommandLimits): Promise<BoundedCommandResult> {
  CommandSpecSchema.parse(command);
  if (!Number.isInteger(limits.timeoutMs) || limits.timeoutMs <= 0 || limits.timeoutMs > 600_000) throw new Error("Invalid command timeout");
  const [file, ...args] = Array.isArray(command) ? command : parseCommandString(command);
  // Configured commands are trusted owner code, but they must not inherit a
  // stale or poisoned repository-selection environment: descendant Git
  // invocations would otherwise observe a different repository than the
  // validated worktree. Operator identity/transport configuration is retained.
  const result = await runProcess(file!, args, { cwd, ...limits, reject: false, env: executionGitEnv() });
  return { passed: !result.failure && result.exitCode === 0, output: result.output, timedOut: result.failure === "timeout", truncated: result.truncated, exitCode: result.exitCode, failure: result.failure };
}
