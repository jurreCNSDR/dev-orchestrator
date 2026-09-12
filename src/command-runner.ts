import { execa, execaCommand } from "execa";

export type CommandSpec = string | string[];
export interface CommandLimits { timeoutMs: number; maxOutputBytes: number }
export interface BoundedCommandResult { passed: boolean; output: string; timedOut: boolean; truncated: boolean; exitCode?: number }

const TRUNCATION_MARKER = "\n...[output truncated by dev-orchestrator]...\n";

export async function runBoundedCommand(command: CommandSpec, cwd: string, limits: CommandLimits): Promise<BoundedCommandResult> {
  const display = Array.isArray(command) ? command.join(" ") : command;
  try {
    const result = Array.isArray(command)
      ? await execa(command[0]!, command.slice(1), { cwd, all: true, timeout: limits.timeoutMs, maxBuffer: limits.maxOutputBytes, reject: false })
      : await execaCommand(command, { cwd, all: true, timeout: limits.timeoutMs, maxBuffer: limits.maxOutputBytes, reject: false });
    const output = bounded(result.all ?? "", limits.maxOutputBytes);
    return { passed: result.exitCode === 0 && !result.failed, output: output.value, timedOut: Boolean(result.timedOut), truncated: output.truncated || Boolean(result.isCanceled && result.exitCode === undefined), exitCode: result.exitCode };
  } catch (error) {
    const failed = error as { all?: string; shortMessage?: string; timedOut?: boolean; isCanceled?: boolean; exitCode?: number };
    const output = bounded(failed.all ?? failed.shortMessage ?? `${display} failed`, limits.maxOutputBytes);
    return { passed: false, output: output.value, timedOut: Boolean(failed.timedOut), truncated: output.truncated, exitCode: failed.exitCode };
  }
}

function bounded(value: string, max: number): { value: string; truncated: boolean } {
  if (Buffer.byteLength(value, "utf8") <= max) return { value, truncated: false };
  const markerBytes = Buffer.byteLength(TRUNCATION_MARKER, "utf8");
  const content = Buffer.from(value, "utf8").subarray(0, Math.max(0, max - markerBytes)).toString("utf8");
  return { value: content + TRUNCATION_MARKER, truncated: true };
}
