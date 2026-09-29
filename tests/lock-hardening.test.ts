import { afterEach, describe, expect, it } from "vitest";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile, readFile, rm, unlink, stat, mkdir, copyFile, chmod } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { ActiveRunLock, inspectLock, recoverLock } from "../src/lock.js";
import { execa } from "execa";

const roots: string[] = [], children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await once(child, "exit"); }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "lock-hardening-"));
  roots.push(root);
  // Workflow state must live outside the target repository (issue #32), so
  // runner fixtures use a sibling state directory; lock-only tests below
  // keep using paths inside the fixture where no path validation runs.
  await mkdir(`${root}-state`, { recursive: true });
  roots.push(`${root}-state`);
  // Runner fixtures must satisfy repository/record path boundaries with a
  // real Git repository (a bare `.git/HEAD` marker no longer validates).
  // Lock-only tests ignore these files.
  await execa("git", ["init", "-b", "main"], { cwd: root });
  await execa("git", ["config", "user.email", "lock@example.test"], { cwd: root });
  await execa("git", ["config", "user.name", "Lock Test"], { cwd: root });
  await writeFile(join(root, "BACKLOG.md"), "# Backlog\n");
  await writeFile(join(root, "CHANGELOG.md"), "# Changelog\n");
  await execa("git", ["add", "-A"], { cwd: root });
  await execa("git", ["commit", "-m", "fixture"], { cwd: root });
  return root;
}
function worker(root: string, mode = "run", behavior = "hold") {
  const child = fork(new URL("./fixtures/runner-process.ts", import.meta.url), [root, mode, behavior], { execArgv: ["--import", "tsx"], stdio: ["ignore", "pipe", "pipe", "ipc"] });
  children.push(child);
  const messages: unknown[] = [];
  child.on("message", (message) => messages.push(message));
  const exited = once(child, "exit");
  return { child, messages, exited };
}
describe("workflow lock recovery and process admission", () => {
  it("shows corrupt locks in status with missing/invalid state and recovers through the CLI", async () => {
    const root = await fixture(), statePath = join(`${root}-state`, "run.json"), config = join(root, "workflow.yml");
    await writeFile(config, JSON.stringify({ repository: "owner/repo", repositoryPath: root, statePath }));
    await writeFile(`${statePath}.lock`, "");
    const cli = (command: string, ...args: string[]) => execa(process.execPath, ["--import", "tsx", "src/cli.ts", command, "--config", config, ...args], { reject: false });
    const missing = await cli("status", "--json");
    expect(missing.stderr).toContain("corrupt");
    await writeFile(statePath, "{");
    const invalid = await cli("status");
    expect(invalid.exitCode).toBe(1); expect(invalid.stderr).toContain("corrupt"); expect(invalid.stderr).toContain("malformed JSON");
    expect((await cli("recover-lock")).exitCode).toBe(1);
    expect((await cli("recover-lock", "--confirm")).exitCode).toBe(0);
    expect(await inspectLock(`${statePath}.lock`)).toEqual({ status: "absent" });
  });
  it("recovers empty and malformed locks, but refuses a live owner", async () => {
    const path = join(await fixture(), "run.lock");
    for (const data of ["", "{"]) {
      await writeFile(path, data);
      expect(await inspectLock(path)).toMatchObject({ status: "corrupt" });
      await recoverLock(path);
      expect(await inspectLock(path)).toEqual({ status: "absent" });
    }
    const lock = new ActiveRunLock(path); await lock.acquire();
    await expect(recoverLock(path)).rejects.toThrow("still alive");
    expect(await inspectLock(path)).toMatchObject({ status: "valid", metadata: { hostname: hostname(), pid: process.pid } });
    await lock.release();
  });
  it("refuses to release a replacement lock", async () => {
    const path = join(await fixture(), "run.lock"), old = new ActiveRunLock(path), replacement = new ActiveRunLock(path);
    await old.acquire(); await unlink(path); await replacement.acquire();
    await expect(old.release()).rejects.toThrow("ownership changed");
    expect((await inspectLock(path)).status).toBe("valid");
    await replacement.release();
  });
  it("serializes simultaneous recovery and never removes a newly acquired lock", async () => {
    const path = join(await fixture(), "run.lock"); await writeFile(path, "");
    await Promise.allSettled([recoverLock(path), recoverLock(path)]);
    const lock = new ActiveRunLock(path); await lock.acquire();
    await expect(recoverLock(path)).rejects.toThrow("alive");
    await lock.release();
  });
  it("refuses run, backlog and resume contenders before any adapter or state mutation", async () => {
    const root = await fixture();
    const holder = worker(root); expect((await once(holder.child, "message"))[0]).toBe("ADMITTED");
    const before = await readFile(join(`${root}-state`, "run.json.lock"));
    const contenders = [worker(root, "run"), worker(root, "backlog"), worker(root, "resume")];
    await Promise.all(contenders.map((item) => item.exited));
    for (const contender of contenders) {
      expect(contender.messages).toHaveLength(1);
      expect(String(contender.messages[0])).toContain("Workflow lock");
    }
    expect(await readFile(join(`${root}-state`, "run.json.lock"))).toEqual(before);
    await expect(stat(join(`${root}-state`, "run.json"))).rejects.toMatchObject({ code: "ENOENT" });
    holder.child.send("release"); await holder.exited;
    expect(await inspectLock(join(`${root}-state`, "run.json.lock"))).toEqual({ status: "absent" });
  });
  it("admits only one of two simultaneous runner processes", async () => {
    const root = await fixture(), first = worker(root), second = worker(root);
    await Promise.race([once(first.child, "message"), once(second.child, "message")]);
    // Whichever is admitted holds the lock until both have reported their result.
    while (!first.messages.length || !second.messages.length) await new Promise((resolve) => setTimeout(resolve, 10));
    expect([...first.messages, ...second.messages].filter((item) => item === "ADMITTED")).toHaveLength(1);
    const owner = first.messages.includes("ADMITTED") ? first : second;
    owner.child.send("release"); await Promise.all([first.exited, second.exited]);
    expect(await inspectLock(join(`${root}-state`, "run.json.lock"))).toEqual({ status: "absent" });
  });
  it.each(["process", "git", "harness"])("keeps ownership during %s shutdown, including repeated signals", async (behavior) => {
    const root = await fixture();
    await mkdir(join(root, "bin"));
    for (const tool of ["git", "codex"]) {
      await copyFile(new URL("./fixtures/slow-tool.sh", import.meta.url), join(root, "bin", tool));
      await chmod(join(root, "bin", tool), 0o700);
    }
    const holder = worker(root, "run", behavior);
    let output = "";
    const ready = behavior === "git"
      // Git captures stdout internally; the fixture signals readiness on disk.
      ? (async () => {
        const deadline = Date.now() + 3000;
        while (true) {
          try { await stat(join(root, "tool-ready")); return; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" || Date.now() > deadline) throw error; }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      })()
      : new Promise<void>((resolve) => holder.child.stdout!.on("data", (chunk) => { output += String(chunk); if (output.includes("CHILD_READY")) resolve(); }));
    await ready;
    holder.child.kill("SIGTERM"); holder.child.kill("SIGINT");
    const contender = worker(root); await contender.exited;
    expect(contender.messages.some((item) => String(item).includes("Workflow lock"))).toBe(true);
    await holder.exited;
    expect(holder.messages).not.toContain("MUTATION");
    expect(await inspectLock(join(`${root}-state`, "run.json.lock"))).toEqual({ status: "absent" });
  }, 6000);
  it("retains the lock when shutdown cannot be confirmed", async () => {
    const root = await fixture(), holder = worker(root, "run", "uncertain");
    await holder.exited;
    expect(holder.messages.some((item) => String(item).includes("Lock retained"))).toBe(true);
    expect((await inspectLock(join(`${root}-state`, "run.json.lock"))).status).toBe("valid");
    await recoverLock(join(`${root}-state`, "run.json.lock"));
  });
});
