import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { assertRunning, assertSupportedPlatform, currentExecution } from "./execution-scope.js";

export type CommandFailure = "nonzero-exit" | "timeout" | "output-limit" | "cancelled" | "spawn-failure" | "descendants" | "termination-unconfirmed";
export const OUTPUT_MARKER = "\n...[output truncated by dev-orchestrator]...\n";
export const MIN_OUTPUT_BYTES = Buffer.byteLength(OUTPUT_MARKER);
export function truncateUtf8(value: string | Buffer, bytes: number, marker = OUTPUT_MARKER): string {
  const input = Buffer.isBuffer(value) ? value : Buffer.from(value);
  if (input.length <= bytes) return input.toString("utf8");
  let end = Math.max(0, bytes - Buffer.byteLength(marker));
  while (end > 0 && (input[end]! & 0xc0) === 0x80) end--;
  return input.subarray(0, end).toString("utf8") + marker;
}
interface ProcessOptions { cwd: string; stdio?: "inherit"; reject?: boolean; timeoutMs?: number; maxOutputBytes?: number; env?: NodeJS.ProcessEnv }
export interface ProcessResult { stdout: string; stderr: string; output: string; exitCode?: number; failure?: CommandFailure; truncated: boolean }
function groupExists(pid: number): boolean {
  try { process.kill(-pid, 0); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
}
/** Conservative existence probe: any lookup failure other than ESRCH means we cannot prove the group is gone. */
function groupStillExists(pid: number): boolean {
  try { return groupExists(pid); }
  catch { return true; }
}
/** Wait briefly for natural reaping before declaring leaked descendants. */
async function groupGoneSoon(pid: number, graceMs: number): Promise<boolean> {
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!groupStillExists(pid)) return true;
    await delay(20);
  }
  return !groupStillExists(pid);
}
// Post-exit grace for stdio close before a missing close implies pipes held by descendants.
const EXIT_CLOSE_GRACE_MS = 500;
// Post-close grace for a lingering group leader/zombie or short-lived helper to reap naturally.
const CLOSE_REAP_GRACE_MS = 200;
function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try { process.kill(-pid, signal); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
}
async function terminateGroup(pid: number): Promise<boolean> {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    signalGroup(pid, signal);
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      if (!groupExists(pid)) return true;
      await delay(20);
    }
  }
  return !groupExists(pid);
}
/** Every child owns a process group; completion includes descendant cleanup. */
export async function runProcess(file: string, args: string[], options: ProcessOptions): Promise<ProcessResult> {
  assertSupportedPlatform();
  assertRunning();
  const scope = currentExecution();
  const task = execute();
  scope?.processes.add(task);
  try { return await task; } finally { scope?.processes.delete(task); }

  async function execute(): Promise<ProcessResult> {
    const cap = options.maxOutputBytes ?? 100 * 1024 * 1024;
    if (!Number.isInteger(cap) || cap < MIN_OUTPUT_BYTES) throw new Error(`maxOutputBytes must be at least ${MIN_OUTPUT_BYTES}`);
    const child = spawn(file, args, { cwd: options.cwd, detached: true, stdio: options.stdio ?? ["ignore", "pipe", "pipe"], ...(options.env ? { env: options.env } : {}) });
    let failure: CommandFailure | undefined;
    let exitCode: number | undefined;
    let total = 0;
    const chunks: Buffer[] = [], stdout: Buffer[] = [], stderr: Buffer[] = [];
    let stopped: Promise<boolean> | undefined;
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    let exitWatchdog: ReturnType<typeof setTimeout> | undefined;
    let closeSettled = false;
    const clearExitWatchdog = () => { if (exitWatchdog) { clearTimeout(exitWatchdog); exitWatchdog = undefined; } };
    const stop = (reason: CommandFailure) => {
      failure ??= reason;
      clearExitWatchdog();
      stopped ??= (async () => {
        let confirmed = false;
        try { confirmed = child.pid === undefined || await terminateGroup(child.pid); } catch { confirmed = false; }
        if (!confirmed) {
          failure = "termination-unconfirmed";
          if (scope) { scope.terminationConfirmed = false; scope.cancel(); }
        }
        child.stdout?.destroy(); child.stderr?.destroy(); child.unref();
        closeSettled = true;
        resolveDone();
        return confirmed;
      })();
    };
    const capture = (destination: Buffer[]) => (data: Buffer) => {
      if (total > cap) return;
      const kept = data.subarray(0, Math.max(0, cap - total));
      chunks.push(kept); destination.push(kept);
      total += data.length;
      if (total > cap) stop("output-limit");
    };
    child.stdout?.on("data", capture(stdout));
    child.stderr?.on("data", capture(stderr));
    child.once("error", () => { failure ??= "spawn-failure"; clearExitWatchdog(); closeSettled = true; resolveDone(); });
    child.once("exit", (code) => {
      exitCode = code ?? undefined;
      if (code !== 0) failure ??= "nonzero-exit";
      // Do not inspect the process group on exit: the leader may still be
      // visible as a zombie before Node reaps it, and stdio close has not
      // necessarily fired. Defer leak detection until close, with a watchdog
      // for descendants holding pipes open (close never fires).
      if (stopped || closeSettled) return;
      if (child.pid === undefined) return;
      const pid = child.pid;
      clearExitWatchdog();
      exitWatchdog = setTimeout(() => {
        exitWatchdog = undefined;
        if (stopped || closeSettled) return;
        if (groupStillExists(pid)) stop("descendants");
      }, EXIT_CLOSE_GRACE_MS);
    });
    child.once("close", () => {
      clearExitWatchdog();
      if (stopped || closeSettled) return;
      // Close means the leader was reaped and stdio is closed. A remaining
      // group at this point is a true leaked descendant, but allow a brief
      // reap grace for short-lived helpers before failing.
      if (child.pid === undefined) { closeSettled = true; resolveDone(); return; }
      const pid = child.pid;
      void (async () => {
        if (await groupGoneSoon(pid, CLOSE_REAP_GRACE_MS)) {
          if (stopped || closeSettled) return;
          closeSettled = true;
          resolveDone();
        } else if (!stopped && !closeSettled) {
          stop("descendants");
        }
      })();
    });
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => stop("timeout"), options.timeoutMs);
    const cancel = () => stop("cancelled");
    const standaloneSignal = (signal: NodeJS.Signals) => {
      process.exitCode = signal === "SIGINT" ? 130 : 143;
      cancel();
    };
    if (!scope) { process.on("SIGINT", standaloneSignal); process.on("SIGTERM", standaloneSignal); }
    scope?.controller.signal.addEventListener("abort", cancel, { once: true });
    if (scope?.controller.signal.aborted) cancel();
    try { await done; await stopped; }
    finally {
      clearTimeout(timer); clearExitWatchdog(); scope?.controller.signal.removeEventListener("abort", cancel);
      if (!scope) { process.removeListener("SIGINT", standaloneSignal); process.removeListener("SIGTERM", standaloneSignal); }
    }
    const decoded = Buffer.concat(chunks).toString("utf8");
    const truncated = total > cap || Buffer.byteLength(decoded) > cap;
    if (truncated) failure ??= "output-limit";
    // Force marker insertion even though retained storage itself never exceeds cap.
    const output = truncated ? truncateUtf8(decoded + "x", cap) : decoded;
    const result: ProcessResult = { stdout: Buffer.concat(stdout).toString("utf8").trimEnd(), stderr: Buffer.concat(stderr).toString("utf8").trimEnd(), output, exitCode, failure, truncated };
    if (failure && options.reject !== false) throw new Error(`${file} failed (${failure})${output ? `: ${output}` : ""}`);
    return result;
  }
}
