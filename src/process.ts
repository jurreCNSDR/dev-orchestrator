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
// Issue #34 reproduction (2026-09-29, Node v25.3.0, git 2.49.0, darwin), full
// evidence on the issue record:
// - Detached same-group helpers holding no stdio pipes and exiting on their own
//   were killed and reported as `descendants` whenever they outlived close by more
//   than the old 200ms grace: 15/15 failures at 250/400/700ms lifetimes, 10/10
//   passes at 50/100ms, though each command itself exited 0.
// - Real helper-class durations exceed the old grace by an order of magnitude:
//   foreground `git gc` on a ~240MB scratch repo measured 2708ms. Background
//   `gc --auto` detaches out of the process group (25 + 15 + 10 commits across
//   three scratch repos, 0 descendants failures), so in-group lingering is the
//   shutdown/teardown class (post-commit hooks, bundler service shutdown,
//   worker teardown), measured here up to 700ms plus scheduler inflation under
//   CPU load. The 1000ms grace covers that demonstrated class with margin; a
//   larger grace would delay every genuine-leak verdict for no measured benefit.
// - This repo's own validation commands (eslint, tsc, vitest, build, repeated
//   and under load) showed 0 descendants failures before and after.
// The grace is an early-exit polling deadline, so commands without lingerers pay
// nothing extra (a 700ms helper resolves in ~850ms, not grace + overhead); groups
// still present at the deadline are terminated and reported exactly as before.
// Worst-case settle arithmetic stays inside the withLock 5s bound (1s + 1s signal
// waits + 0.5s exit watchdog + this grace). The pipe-holding leak path and the
// termination budgets are unchanged.
const CLOSE_REAP_GRACE_MS = 1000;
// How long each escalation signal waits for the leader's exit event before
// escalating or declaring cleanup unresolved. Mirrors the previous 2x1s
// budget so the withLock 5s settle bound still covers the sequence.
const SIGNAL_EXIT_WAIT_MS = 1000;
function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try { process.kill(-pid, signal); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
}
/** Event-driven wait for the leader's exit; resolves immediately on exit. */
async function waitForLeaderExit(exited: () => boolean, exitSettled: Promise<void>, timeoutMs: number): Promise<boolean> {
  if (exited()) return true;
  return Promise.race([exitSettled.then(() => true), delay(timeoutMs).then(() => false)]);
}
/**
 * Event-driven termination: the leader's `exit` event (not `kill` polling)
 * proves the leader is done. Group probing only detects residual descendants
 * after the leader exited, or genuine ambiguity when no exit was observed.
 * A terminated-but-not-yet-reaped leader must never become
 * `termination-unconfirmed` on its own.
 */
async function terminateConfirmed(pid: number, exited: () => boolean, exitSettled: Promise<void>): Promise<boolean> {
  signalGroup(pid, "SIGTERM");
  if (await waitForLeaderExit(exited, exitSettled, SIGNAL_EXIT_WAIT_MS)) {
    if (await groupGoneSoon(pid, CLOSE_REAP_GRACE_MS)) return true;
    signalGroup(pid, "SIGKILL");
    return groupGoneSoon(pid, SIGNAL_EXIT_WAIT_MS);
  }
  signalGroup(pid, "SIGKILL");
  if (await waitForLeaderExit(exited, exitSettled, SIGNAL_EXIT_WAIT_MS)) {
    return groupGoneSoon(pid, CLOSE_REAP_GRACE_MS);
  }
  return !groupStillExists(pid);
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
    let leaderExited = false;
    let resolveExit!: () => void;
    const exitSettled = new Promise<void>((resolve) => { resolveExit = resolve; });
    const markExited = () => { leaderExited = true; resolveExit(); };
    let exitWatchdog: ReturnType<typeof setTimeout> | undefined;
    let closeSettled = false;
    const clearExitWatchdog = () => { if (exitWatchdog) { clearTimeout(exitWatchdog); exitWatchdog = undefined; } };
    const stop = (reason: CommandFailure) => {
      failure ??= reason;
      clearExitWatchdog();
      stopped ??= (async () => {
        let confirmed = false;
        try { confirmed = child.pid === undefined || await terminateConfirmed(child.pid, () => leaderExited, exitSettled); } catch { confirmed = false; }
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
    child.once("error", () => { failure ??= "spawn-failure"; clearExitWatchdog(); markExited(); closeSettled = true; resolveDone(); });
    child.once("exit", (code) => {
      exitCode = code ?? undefined;
      if (code !== 0) failure ??= "nonzero-exit";
      // The exit event is authoritative proof the leader finished; group
      // visibility after this point can only mean descendants or reaping
      // delay, never a still-executing leader.
      markExited();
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
      markExited();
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
