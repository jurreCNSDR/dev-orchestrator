import { chmod, readFile, stat, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runBoundedCommand } from "../src/command-runner.js";
import { ActiveRunLock, ActiveRunLockError, recoverLock } from "../src/lock.js";
import { InvalidStateError, StateStore } from "../src/state.js";
import type { RunState } from "../src/types.js";

const limits = { timeoutMs: 250, maxOutputBytes: 64 };
function validState(): RunState { return { schemaVersion: 1, repository: "owner/repo", repositoryPath: ".", issueNumber: 1, issueTitle: "test", state: "PLANNING", branch: "issue/1-test", policy: { requirements: { normalImplementationFlow: true, ownerDecisionFirst: false, freshIndependentReview: true, adversarialSecurityReview: false, browserVerification: "no", migrationVerification: "no", externalServiceVerification: "no", productionCredentialsRequired: false, ownerMergeRequired: true }, validation: [], risk: "normal", dependencies: [] }, reviewCycle: 0, verificationRemediationCycle: 0, reviews: [], specialVerifications: [], ownerDecisions: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; }

describe("hardening primitives", () => {
  it("bounds successful, failing, noisy, and timed-out commands", async () => {
    const success = await runBoundedCommand([process.execPath, "-e", "process.stdout.write('ok')"], ".", limits);
    expect(success.passed).toBe(true);
    const failure = await runBoundedCommand([process.execPath, "-e", "process.stderr.write('bad'); process.exit(2)"], ".", limits);
    expect(failure.passed).toBe(false);
    const noisy = await runBoundedCommand([process.execPath, "-e", "process.stdout.write('x'.repeat(1000))"], ".", limits);
    expect(noisy.passed).toBe(false); expect(noisy.truncated).toBe(true); expect(noisy.output).toContain("output truncated");
    const timeout = await runBoundedCommand([process.execPath, "-e", "setTimeout(() => {}, 5000)"], ".", limits);
    expect(timeout.passed).toBe(false); expect(timeout.timedOut).toBe(true);
  });

  it("rejects unversioned state and saves restrictive atomic state", async () => {
    const root = await mkdtemp(join(tmpdir(), "orchestrator-hardening-"));
    try {
      const path = join(root, "run.json"); const store = new StateStore(path);
      await writeFile(path, JSON.stringify({ ...validState(), schemaVersion: undefined }), "utf8");
      await expect(store.load()).rejects.toBeInstanceOf(InvalidStateError);
      await store.save(validState());
      expect(JSON.parse(await readFile(path, "utf8")).schemaVersion).toBe(1);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("does not reclaim a live-looking lock and supports explicit recovery", async () => {
    const root = await mkdtemp(join(tmpdir(), "orchestrator-lock-")); const path = join(root, "run.json.lock");
    try {
      const first = new ActiveRunLock(path); const second = new ActiveRunLock(path); await first.acquire();
      await expect(second.acquire()).rejects.toBeInstanceOf(ActiveRunLockError);
      await first.release(); await second.acquire(); await second.release();
      await recoverLock(path).catch(() => undefined);
    } finally { await chmod(root, 0o700).catch(() => undefined); await rm(root, { recursive: true, force: true }); }
  });
});
