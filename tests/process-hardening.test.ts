import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runBoundedCommand } from "../src/command-runner.js";
import { runVerification } from "../src/verify.js";
import { ExecutionScope, withinExecution } from "../src/execution-scope.js";
import { MIN_OUTPUT_BYTES } from "../src/process.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const run = (source: string, cap = 64, timeoutMs = 2000) => runBoundedCommand([process.execPath, "-e", source], ".", { timeoutMs, maxOutputBytes: cap });

describe("bounded process execution", () => {
  it("fails combined stdout/stderr overflow even when each stream is under the cap", async () => {
    const result = await run("process.stdout.write('a'.repeat(50));process.stderr.write('b'.repeat(50))");
    expect(result).toMatchObject({ passed: false, failure: "output-limit", truncated: true });
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(64);
    expect(result.output).toContain("output truncated");
  });
  it("accepts exact-cap output and rejects limits too small for the marker", async () => {
    expect(await run("process.stdout.write('a'.repeat(64))")).toMatchObject({ passed: true, truncated: false });
    await expect(run("process.exit(0)", 1)).rejects.toThrow("maxOutputBytes");
    const result = await run("process.stdout.write('x'.repeat(1000))", MIN_OUTPUT_BYTES);
    expect(Buffer.byteLength(result.output)).toBe(MIN_OUTPUT_BYTES);
  });
  it("cuts UTF-8 without replacement characters or exceeding the cap", async () => {
    const result = await run("process.stdout.write('😀'.repeat(100))", 65);
    expect(result.output).not.toContain("�");
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(65);
  });
  it("bounds diagnostic expansion from invalid UTF-8 output", async () => {
    const result = await run("process.stdout.write(Buffer.alloc(64,255))");
    expect(result.passed).toBe(false);
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(64);
  });
  it("preserves timeout and spawn failure metadata with no child output", async () => {
    const result = await runVerification(".", [[process.execPath, "-e", "setTimeout(()=>{},10000)"]], { timeoutMs: 100, maxOutputBytes: 64 });
    expect(result.checks[0]).toMatchObject({ passed: false, failure: "timeout", output: "" });
    expect(await runBoundedCommand(["/no-such-command-hardening-test"], ".", { timeoutMs: 100, maxOutputBytes: 64 })).toMatchObject({ passed: false, failure: "spawn-failure" });
  });
  it("preserves output-limit when cleanup succeeds on a live child", async () => {
    const result = await run("setInterval(()=>{process.stdout.write('x'.repeat(50))},5)", 128, 2000);
    expect(result).toMatchObject({ passed: false, failure: "output-limit", truncated: true });
  });
  it("ignores transient group-visibility noise after the leader exits", async () => {
    // Simulates scheduling/reaping delay: existence probes report the group
    // present until the escalation completes, even though the leader already
    // exited on SIGTERM. The original timeout must survive, not become
    // termination-unconfirmed. Hook-counted, not timing-raced.
    const realKill = process.kill.bind(process);
    let sigkillSeen = false;
    const spy = vi.spyOn(process, "kill").mockImplementation(((pid: number, signal?: string | number): boolean => {
      if (pid < 0 && signal === "SIGKILL") sigkillSeen = true;
      if (pid < 0 && signal === 0 && !sigkillSeen) return true;
      return (realKill as (pid: number, signal?: string | number) => boolean)(pid, signal);
    }) as typeof process.kill);
    try {
      const result = await run("setTimeout(()=>{},10000)", 64, 200);
      expect(result).toMatchObject({ passed: false, failure: "timeout", truncated: false });
    } finally {
      spy.mockRestore();
    }
  });
  it("reports termination-unconfirmed only when cleanup is genuinely unresolved", async () => {
    // SIGKILL delivery itself fails (non-ESRCH), so cleanup cannot be proven.
    // Fail-closed: the original timeout is replaced and the scope records it.
    const root = await mkdtemp(join(tmpdir(), "process-hardening-")); roots.push(root);
    const ready = join(root, "ready");
    const realKill = process.kill.bind(process);
    const spy = vi.spyOn(process, "kill").mockImplementation(((pid: number, signal?: string | number): boolean => {
      if (pid < 0 && signal === "SIGKILL") {
        const error = new Error("mocked unkillable group") as NodeJS.ErrnoException;
        error.code = "EPERM";
        throw error;
      }
      return (realKill as (pid: number, signal?: string | number) => boolean)(pid, signal);
    }) as typeof process.kill);
    const scope = new ExecutionScope();
    try {
      const result = await withinExecution(scope, () => runBoundedCommand(
        [process.execPath, "-e", `require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000)`],
        ".",
        { timeoutMs: 200, maxOutputBytes: 64 },
      ));
      expect(result).toMatchObject({ passed: false, failure: "termination-unconfirmed" });
      expect(scope.terminationConfirmed).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const pid = Number(await readFile(ready, "utf8"));
    process.kill(-pid, "SIGKILL");
    const deadline = Date.now() + 5000;
    for (;;) {
      try { process.kill(pid, 0); }
      catch { break; }
      if (Date.now() > deadline) throw new Error("leaked test child survived SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });
  it("kills descendants holding inherited pipes, including a SIGTERM-resistant child", async () => {
    const root = await mkdtemp(join(tmpdir(), "process-hardening-")); roots.push(root);
    const ready = join(root, "ready"), late = join(root, "late");
    const child = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(late)},'unsafe'),6000);setInterval(()=>{},1000)`;
    const source = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:'inherit'});setInterval(()=>{},1000)`;
    const started = Date.now();
    const result = await run(source, 128, 700);
    expect(result.failure).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(5000);
    const pid = Number(await readFile(ready, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
    await expect(stat(late)).rejects.toMatchObject({ code: "ENOENT" });
  }, 8000);
  it("tolerates short-lived same-group helpers without reporting descendants", async () => {
    // A same-group child that exits shortly after the parent and does not
    // hold stdio pipes must not turn a clean exit into a descendants
    // failure. The old exit-time group probe saw the helper still alive and
    // failed; the close-time check allows a brief reap grace.
    const helper = `setTimeout(()=>{},100)`;
    const source = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(helper)}],{stdio:'ignore'});c.unref();process.exit(0);`;
    const result = await run(source, 128, 2000);
    expect(result).toMatchObject({ passed: true });
    expect(result.failure).toBeUndefined();
  });
  it("tolerates detached helpers that outlive the old reap grace (issue #34)", async () => {
    // Reproduction shape from #34: a same-group child holding no stdio pipes
    // that exits on its own ~400ms after the parent — like post-commit `git gc`,
    // bundler service shutdown or test-worker teardown. Under the old 200ms
    // post-close grace this clean exit was killed and reported as descendants;
    // the extended grace lets it reap naturally. Fails if the grace regresses.
    const helper = `setTimeout(()=>{},400)`;
    const source = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(helper)}],{stdio:'ignore'});c.unref();process.exit(0);`;
    const result = await run(source, 128, 10000);
    expect(result).toMatchObject({ passed: true });
    expect(result.failure).toBeUndefined();
  });
  it("still reports close-path descendants that never exit (issue #34)", async () => {
    const root = await mkdtemp(join(tmpdir(), "process-hardening-")); roots.push(root);
    const ready = join(root, "ready"), late = join(root, "late");
    const child = `require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(late)},'unsafe'),8000);setInterval(()=>{},1000)`;
    // Parent exits immediately; the child holds no pipes so close fires, but the
    // group never reaps. Past the grace this must still surface as a descendants
    // failure and terminate the leak — the extended grace delays the verdict, it
    // never excuses a genuine leak.
    const source = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:'ignore'});c.unref();process.exit(0);`;
    const started = Date.now();
    const result = await run(source, 128, 15000);
    expect(result.failure).toBe("descendants");
    expect(Date.now() - started).toBeLessThan(9000);
    const pid = Number(await readFile(ready, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
    await expect(stat(late)).rejects.toMatchObject({ code: "ENOENT" });
  }, 12000);
  it("reports leaked descendants holding pipes even when the parent exits promptly", async () => {
    const root = await mkdtemp(join(tmpdir(), "process-hardening-")); roots.push(root);
    const ready = join(root, "ready"), late = join(root, "late");
    const child = `require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setTimeout(()=>require('node:fs').writeFileSync(${JSON.stringify(late)},'unsafe'),5000);setInterval(()=>{},1000)`;
    // Parent exits immediately; the inheriting child holds the pipes open so
    // close never fires. The post-exit watchdog must still surface this as a
    // descendants failure and terminate the leak.
    const source = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:'inherit'});c.unref();process.exit(0);`;
    const started = Date.now();
    const result = await run(source, 128, 10000);
    expect(result.failure).toBe("descendants");
    expect(Date.now() - started).toBeLessThan(6000);
    const pid = Number(await readFile(ready, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
    await expect(stat(late)).rejects.toMatchObject({ code: "ENOENT" });
  }, 8000);
  it("cancels supervised work and prevents subsequent execution", async () => {
    const scope = new ExecutionScope();
    await withinExecution(scope, async () => {
      const task = run("setInterval(()=>{},1000)");
      scope.cancel();
      expect(await task).toMatchObject({ failure: "cancelled", passed: false });
      expect(scope.processes.size).toBe(0);
      await expect(run("process.exit(0)")).rejects.toThrow("interrupted");
    });
  });
  it("keeps cancellation stable across repeated signals", async () => {
    const scope = new ExecutionScope();
    await withinExecution(scope, async () => {
      const task = run("setInterval(()=>{},1000)");
      scope.cancel();
      scope.cancel();
      scope.cancel();
      expect(await task).toMatchObject({ failure: "cancelled", passed: false });
      expect(scope.terminationConfirmed).toBe(true);
      expect(scope.processes.size).toBe(0);
    });
  });
  it("runs argv commands only in the requested directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "process-cwd-")); roots.push(root);
    const result = await runBoundedCommand([process.execPath, "-e", "process.stdout.write(process.cwd())"], root, { timeoutMs: 2000, maxOutputBytes: 1024 });
    expect(result.passed).toBe(true);
    expect(result.output.endsWith(root.split("/").at(-1)!)).toBe(true);
  });
});
