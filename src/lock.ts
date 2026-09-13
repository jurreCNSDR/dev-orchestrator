import { mkdir, open, lstat, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { readBoundedFile } from "./bounded-file.js";

const metadataSchema = z.object({ pid: z.number().int().positive(), startedAt: z.string().datetime(), hostname: z.string().min(1), token: z.string().uuid().optional() });
export type LockMetadata = z.infer<typeof metadataSchema>;
export type LockInspection =
  | { status: "absent" }
  | { status: "valid"; metadata: LockMetadata; identity: string }
  | { status: "corrupt" | "unreadable"; detail: string; identity?: string };

export class ActiveRunLockError extends Error {
  constructor(public readonly lockPath: string, public readonly inspection: LockInspection) {
    super(`Workflow lock at ${lockPath}: ${JSON.stringify(inspection)}. Inspect the owner and descendants before using recover-lock --confirm --config <path>.`);
    this.name = "ActiveRunLockError";
  }
}
async function identity(path: string): Promise<string | undefined> {
  try { const info = await lstat(path); return `${info.dev}:${info.ino}`; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
async function unlinkOwned(path: string, expected: string): Promise<void> {
  if (await identity(path) !== expected) throw new Error(`Lock identity changed at ${path}; refusing removal.`);
  await unlink(path);
}

/** Serializes admission, release and recovery. A crashed guard is never reclaimed. */
async function guarded<T>(path: string, work: () => Promise<T>): Promise<T> {
  const guardPath = `${path}.guard`;
  await mkdir(dirname(path), { recursive: true });
  const deadline = Date.now() + 1000;
  let handle;
  while (!handle) {
    try { handle = await open(guardPath, "wx", 0o600); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) throw new Error(`Lock operation guard exists at ${guardPath}. Stop all workflow/recovery processes and inspect it before manually removing a stale guard.`);
      await delay(20);
    }
  }
  const info = await handle.stat();
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, hostname: hostname(), startedAt: new Date().toISOString() }));
    return await work();
  } finally {
    await handle.close();
    await unlinkOwned(guardPath, `${info.dev}:${info.ino}`);
  }
}

export class ActiveRunLock {
  private owner?: { identity: string; token: string };
  readonly path: string;
  constructor(path: string) { this.path = resolve(path); }

  async acquire(): Promise<void> {
    await guarded(this.path, async () => {
      let handle;
      try { handle = await open(this.path, "wx", 0o600); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ActiveRunLockError(this.path, await inspectLock(this.path));
        throw error;
      }
      const info = await handle.stat();
      const owner = { identity: `${info.dev}:${info.ino}`, token: randomUUID() };
      try {
        await handle.writeFile(`${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), hostname: hostname(), token: owner.token })}\n`);
        await handle.sync();
        this.owner = owner;
      } catch (error) { await unlinkOwned(this.path, owner.identity); throw error; }
      finally { await handle.close(); }
    });
  }
  async release(): Promise<void> {
    if (!this.owner) return;
    await guarded(this.path, async () => {
      const inspection = await inspectLock(this.path);
      if (inspection.status !== "valid" || inspection.metadata.token !== this.owner!.token) throw new Error(`Lock ownership changed at ${this.path}; refusing release.`);
      await unlinkOwned(this.path, this.owner!.identity);
      this.owner = undefined;
    });
  }
}

export async function inspectLock(path: string): Promise<LockInspection> {
  try {
    const { data, identity } = await readBoundedFile(resolve(path), 4096);
    try {
      const result = metadataSchema.safeParse(JSON.parse(data.toString("utf8")));
      if (result.success) return { status: "valid", metadata: result.data, identity };
      return { status: "corrupt", detail: "Invalid lock metadata", identity };
    } catch { return { status: "corrupt", detail: "Malformed or empty lock metadata", identity }; }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent" };
    return { status: "unreadable", detail: error instanceof Error ? error.message : String(error) };
  }
}
export async function recoverLock(path: string): Promise<void> {
  const target = resolve(path);
  const observed = await inspectLock(target);
  if (observed.status === "absent") return;
  if (observed.status === "unreadable") throw new Error(`Cannot safely recover unreadable lock: ${observed.detail}`);
  await guarded(target, async () => {
    const current = await inspectLock(target);
    if (JSON.stringify(current) !== JSON.stringify(observed)) throw new Error("Lock changed during recovery; inspect it again.");
    if (current.status === "valid" && current.metadata.hostname === hostname()) {
      try { process.kill(current.metadata.pid, 0); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") { await unlinkOwned(target, current.identity); return; }
        throw new Error("Cannot establish whether the lock owner is gone; refusing recovery.");
      }
      throw new Error(`Lock owner PID ${current.metadata.pid} is still alive; refusing recovery.`);
    }
    if (current.status === "valid" || current.status === "corrupt") await unlinkOwned(target, current.identity!);
  });
}
