import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CodexCliHarness,
  DEFAULT_HARNESS_TIMEOUT_MS,
  HarnessTimeoutError,
  MAX_HARNESS_TIMEOUT_MS,
} from "../src/harness.js";
import { loadConfig } from "../src/config.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * Install a fake `codex` executable that hangs with a descendant `sleep`,
 * so the test proves the harness terminates the whole process group — not
 * just the leader — and accepts no result.
 */
async function installHangingCodex(root: string): Promise<{ childPidFile: string }> {
  const bin = join(root, "bin");
  await mkdir(bin, { recursive: true });
  const childPidFile = join(root, "sleep.pid");
  await writeFile(
    join(bin, "codex"),
    `#!/bin/sh\nsleep 60 &\necho $! > ${childPidFile}\nwait\n`,
    "utf8",
  );
  await chmod(join(bin, "codex"), 0o755);
  return { childPidFile };
}

async function withFakeCodexPath<T>(root: string, work: () => Promise<T>): Promise<T> {
  const savedPath = process.env.PATH;
  process.env.PATH = `${join(root, "bin")}${delimiter}${savedPath}`;
  try {
    return await work();
  } finally {
    process.env.PATH = savedPath;
  }
}

describe("harness invocation timeout (issue #27)", () => {
  it("uses a generous conservative default bounded by the maximum", () => {
    expect(DEFAULT_HARNESS_TIMEOUT_MS).toBe(1_800_000);
    expect(MAX_HARNESS_TIMEOUT_MS).toBe(3_600_000);
  });

  it("defaults harnessLimits.timeoutMs in configuration", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-timeout-config-"));
    roots.push(root);
    const path = join(root, "workflow.yml");
    await writeFile(path, "repository: example/repository\nrepositoryPath: /tmp/example-repo\n", "utf8");
    expect((await loadConfig(path)).harnessLimits?.timeoutMs).toBe(DEFAULT_HARNESS_TIMEOUT_MS);
  });

  it("rejects a harness timeout above the maximum", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-timeout-config-"));
    roots.push(root);
    const path = join(root, "workflow.yml");
    await writeFile(
      path,
      `repository: example/repository\nrepositoryPath: /tmp/example-repo\nharnessLimits:\n  timeoutMs: ${MAX_HARNESS_TIMEOUT_MS + 1}\n`,
      "utf8",
    );
    await expect(loadConfig(path)).rejects.toThrow();
  });

  it("times out a hung harness process, kills the group, and accepts no result", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-timeout-"));
    roots.push(root);
    const { childPidFile } = await installHangingCodex(root);
    await withFakeCodexPath(root, async () => {
      const harness = new CodexCliHarness({ timeoutMs: 500 });
      const started = Date.now();
      const failure = await harness
        .plan(process.cwd(), "test prompt", { budgetClass: "balanced", reasoningEffort: "low" })
        .then(() => null, (error: unknown) => error);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(failure).toBeInstanceOf(HarnessTimeoutError);
      expect((failure as HarnessTimeoutError).stage).toBe("plan");
      expect((failure as HarnessTimeoutError).timeoutMs).toBe(500);
      // The descendant sleep must be gone: the group was terminated, so no
      // hung worker survives to hold resources or stall later runs.
      const childPid = Number(await readFile(childPidFile, "utf8"));
      expect(Number.isInteger(childPid)).toBe(true);
      expect(() => process.kill(childPid, 0)).toThrow();
    });
  }, 30_000);

  it("rejects a late valid result as a timeout instead of accepting it", async () => {
    const root = await mkdtemp(join(tmpdir(), "harness-timeout-"));
    roots.push(root);
    const bin = join(root, "bin");
    await mkdir(bin, { recursive: true });
    // A worker that would eventually produce valid output must still lose:
    // the timeout fires first and no gate may pass on the late result.
    await writeFile(
      join(bin, "codex"),
      `#!/bin/sh\nout=""\nprev=""\nfor arg in "$@"; do\n  if [ "$prev" = "--output-last-message" ]; then out="$arg"; fi\n  prev="$arg"\ndone\nsleep 60\necho '{"status":"READY","plan":["late"],"affectedAreas":[],"risks":[],"verificationPlan":[],"decision":null}' > "$out"\n`,
      "utf8",
    );
    await chmod(join(bin, "codex"), 0o755);
    await withFakeCodexPath(root, async () => {
      const harness = new CodexCliHarness({ timeoutMs: 500 });
      const failure = await harness
        .plan(process.cwd(), "test prompt", { budgetClass: "balanced", reasoningEffort: "low" })
        .then(() => null, (error: unknown) => error);
      expect(failure).toBeInstanceOf(HarnessTimeoutError);
    });
  }, 30_000);
});
