import { afterEach, describe, expect, it } from "vitest";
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
  it("runs argv commands only in the requested directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "process-cwd-")); roots.push(root);
    const result = await runBoundedCommand([process.execPath, "-e", "process.stdout.write(process.cwd())"], root, { timeoutMs: 2000, maxOutputBytes: 1024 });
    expect(result.passed).toBe(true);
    expect(result.output.endsWith(root.split("/").at(-1)!)).toBe(true);
  });
});
