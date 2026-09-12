import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export interface LockMetadata { pid: number; startedAt: string; hostname: string }
export class ActiveRunLockError extends Error {
  constructor(public readonly lockPath: string, public readonly metadata?: LockMetadata) {
    super(`An active workflow lock exists at ${lockPath}. Inspect it and, only after confirming the owner is gone, run \`recover-lock --config <path>\` to remove it.`);
    this.name = "ActiveRunLockError";
  }
}

export class ActiveRunLock {
  private handle?: Awaited<ReturnType<typeof open>>;
  constructor(public readonly path: string) {}

  async acquire(): Promise<void> {
    const target = resolve(this.path);
    await mkdir(dirname(target), { recursive: true });
    try {
      this.handle = await open(target, "wx", 0o600);
      await this.handle.writeFile(`${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), hostname: process.env.HOSTNAME ?? "unknown" })}\n`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ActiveRunLockError(target, (await readLock(target)) ?? undefined);
      throw error;
    }
  }

  async release(): Promise<void> {
    if (!this.handle) return;
    await this.handle.close();
    this.handle = undefined;
    await unlink(resolve(this.path)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  }
}

export async function inspectLock(path: string): Promise<LockMetadata | null> { return readLock(resolve(path)); }
export async function recoverLock(path: string): Promise<void> { await unlink(resolve(path)); }
async function readLock(path: string): Promise<LockMetadata | null> {
  try { return JSON.parse(await readFile(path, "utf8")) as LockMetadata; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return undefined as unknown as null;
  }
}
