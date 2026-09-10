import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { RunState } from "./types.js";

const DEFAULT_STATE_PATH = ".dev-orchestrator/run.json";

export class StateStore {
  constructor(private readonly path = DEFAULT_STATE_PATH) {}

  async load(): Promise<RunState | null> {
    try {
      return JSON.parse(await readFile(resolve(this.path), "utf8")) as RunState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async save(state: RunState): Promise<void> {
    const target = resolve(this.path);
    const temp = `${target}.tmp`;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temp, target);
  }

  async transition(state: RunState, next: RunState["state"]): Promise<RunState> {
    const updated = { ...state, state: next, updatedAt: new Date().toISOString() };
    await this.save(updated);
    return updated;
  }
}
