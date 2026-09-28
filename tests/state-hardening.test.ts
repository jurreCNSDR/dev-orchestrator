import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { StateStore, STATE_LIMITS } from "../src/state.js";
import { compileIssueExecutionPolicy, mergePolicyFloor } from "../src/workflow-requirements.js";
import type { RunState } from "../src/types.js";

vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>() }));

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });
function state(): RunState {
  return { schemaVersion: 1, repository: "owner/repo", repositoryPath: ".", issueNumber: 1, issueTitle: "test", state: "PLANNING", branch: "issue/1", policy: compileIssueExecutionPolicy(""), reviewCycle: 0, verificationRemediationCycle: 0, reviews: [], specialVerifications: [], ownerDecisions: [], createdAt: "2026-09-12T10:00:00.000Z", updatedAt: "2026-09-12T10:00:00.000Z" };
}
async function fixture() { const root = await fs.mkdtemp(join(tmpdir(), "state-hardening-")); roots.push(root); return new StateStore(join(root, "run.json")); }
function completed(): RunState {
  const value = state(), sha = "a".repeat(40);
  return { ...value, state: "READY_TO_MERGE", worktreePath: "/tmp/worktree", baseSha: "b".repeat(40), implementationSha: sha, verificationSha: sha, reviewedSha: sha, finalSha: "c".repeat(40), plan: { status: "READY", plan: [], risks: [], affectedAreas: [], verificationPlan: [] }, execution: { status: "COMPLETED", summary: "done", validation: [], risks: [] }, verification: { passed: true, checks: [] }, reviews: [{ kind: "independent", commitSha: sha, createdAt: value.createdAt, result: { verdict: "PASS", findings: [] } }], pullRequest: { number: 1, url: "https://example.test/pull/1" } };
}
describe("durable state validation", () => {
  it("roundtrips bounded near-miss metadata and rejects malformed diagnostic state", async () => {
    const store = await fixture();
    const nearMiss = { reason: "wrong-account" as const, author: "other", commentId: 5652060783, observedAt: state().createdAt };
    await store.save({ ...state(), lastDecisionNearMiss: nearMiss });
    expect((await store.load())?.lastDecisionNearMiss).toEqual(nearMiss);
    for (const override of [
      { reason: "unknown" }, { author: "x".repeat(101) }, { author: "bad\nlogin" },
      { commentId: -1 }, { commentId: Number.MAX_SAFE_INTEGER + 1 }, { observedAt: "invalid" }, { body: "private answer" }
    ]) {
      await fs.writeFile(store.statePath, JSON.stringify({ ...state(), lastDecisionNearMiss: { ...nearMiss, ...override } }));
      await expect(store.load()).rejects.toThrow("invalid");
    }
  });
  it("preserves the decision identity while bounding diagnostics and rejecting invalid anchors", async () => {
    const store = await fixture();
    const value: RunState = { ...state(), state: "WAITING_FOR_OWNER", pendingDecision: { category: "scope", question: "Proceed?", recommendation: "Wait", durability: "issue-only" }, pendingDecisionComment: { id: 5652060783, createdAt: "2026-09-13T07:53:13Z" }, lastGitHubFailure: "x".repeat(20_000) };
    await store.save(value);
    expect((await store.load())?.pendingDecisionComment).toEqual(value.pendingDecisionComment);
    expect((await store.load())?.lastGitHubFailure).toContain("evidence truncated");
    for (const anchor of [{ id: 0, createdAt: value.createdAt }, { id: 1, createdAt: "invalid" }, { id: Number.MAX_SAFE_INTEGER + 1, createdAt: value.createdAt }]) {
      await expect(store.save({ ...value, pendingDecisionComment: anchor })).rejects.toThrow("invalid");
    }
    // Old snapshots remain readable; the runner refuses to guess their anchor.
    await store.save({ ...value, pendingDecisionComment: undefined });
    expect((await store.load())?.state).toBe("WAITING_FOR_OWNER");
  });
  it("roundtrips argv policy without strengthening it on resume", async () => {
    const store = await fixture(), value = state();
    value.policy.validation = [[process.execPath, "-e", "process.exit(0)"]];
    await store.save(value);
    const loaded = (await store.load())!;
    expect(loaded.policy.validation).toEqual(value.policy.validation);
    expect(mergePolicyFloor(loaded.policy, structuredClone(value.policy)).strengthened).toBe(false);
  });
  it.each(["{", JSON.stringify({ ...state(), schemaVersion: 2 }), JSON.stringify({ ...state(), schemaVersion: undefined })])("rejects malformed or incompatible input", async (raw) => {
    const store = await fixture(); await fs.writeFile(store.statePath, raw);
    await expect(store.load()).rejects.toThrow("invalid");
  });
  it.each([
    { state: "READY_TO_MERGE" }, { state: "COMPLETED" }, { state: "WAITING_FOR_OWNER" },
    { createdAt: "invalid" }, { baseSha: "wrong" }, { state: "BLOCKED" },
    { plan: { status: "NEEDS_OWNER", plan: [], risks: [], affectedAreas: [], verificationPlan: [] } }
  ])("rejects contradictory state %j", async (override) => {
    const store = await fixture(); await fs.writeFile(store.statePath, JSON.stringify({ ...state(), ...override }));
    await expect(store.load()).rejects.toThrow("invalid");
  });
  it("accepts complete evidence but rejects stale reviews and missing security gates", async () => {
    const store = await fixture(), value = completed();
    await store.save(value); expect((await store.load())?.state).toBe("READY_TO_MERGE");
    await expect(store.save({ ...value, reviewedSha: "d".repeat(40) })).rejects.toThrow("implementation SHA");
    value.policy.requirements.adversarialSecurityReview = true;
    await expect(store.save(value)).rejects.toThrow("security review");
    expect((await store.load())?.policy.requirements.adversarialSecurityReview).toBe(false);
  });
  it("permits the pre-publication FINALIZING checkpoint", async () => {
    const store = await fixture(); await store.save({ ...completed(), state: "FINALIZING", pullRequest: undefined });
    expect((await store.load())?.state).toBe("FINALIZING");
  });
  it("truncates diagnostic bytes but rejects oversized authority and collections", async () => {
    const store = await fixture(), value = state();
    value.verification = { passed: false, checks: [{ command: "test", passed: false, output: "😀".repeat(100_000), failure: "timeout" }] };
    await store.save(value);
    const output = (await store.load())!.verification!.checks[0]!;
    expect(output.truncated).toBe(true); expect(Buffer.byteLength(output.output)).toBeLessThanOrEqual(STATE_LIMITS.output);
    expect(output.output).toContain("evidence truncated");
    await expect(store.save({ ...state(), repositoryPath: "x".repeat(16_001) })).rejects.toThrow("16000");
    await expect(store.save({ ...state(), policy: { ...state().policy, dependencies: Array.from({ length: 101 }, (_, i) => i + 1) } })).rejects.toThrow();
    await fs.writeFile(store.statePath, JSON.stringify({ ...state(), issueTitle: "x".repeat(16_001) }));
    await expect(store.load()).rejects.toThrow("16000");
  });
  it("rejects oversized files before reading and rejects non-regular files", async () => {
    const store = await fixture(); const handle = await fs.open(store.statePath, "w");
    await handle.truncate(100 * 1024 * 1024); await handle.close();
    await expect(store.load()).rejects.toThrow("exceeds");
    await fs.unlink(store.statePath); await fs.mkdir(store.statePath);
    await expect(store.load()).rejects.toThrow("regular file");
  });
  it("preserves the old checkpoint when replacement fails", async () => {
    const store = await fixture(); await store.save(state());
    const before = await fs.readFile(store.statePath);
    const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("interrupted replacement"));
    await expect(store.save({ ...state(), issueTitle: "new" })).rejects.toThrow("interrupted replacement");
    rename.mockRestore();
    expect(await fs.readFile(store.statePath)).toEqual(before);
    expect(await fs.readdir(join(store.statePath, ".."))).toEqual(["run.json"]);
    expect((await fs.stat(store.statePath)).mode & 0o777).toBe(0o600);
  });
  it.each(["write", "sync"])("preserves the old state after interrupted temporary %s", async (stage) => {
    const store = await fixture(); await store.save(state());
    const before = await fs.readFile(store.statePath);
    const original = fs.open;
    vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
      const handle = await original(...args);
      if (stage === "write") vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => { await handle.write("{partial"); throw new Error("write interrupted"); });
      else vi.spyOn(handle, "sync").mockRejectedValueOnce(new Error("sync interrupted"));
      return handle;
    });
    await expect(store.save({ ...state(), issueTitle: "new" })).rejects.toThrow("interrupted");
    expect(await fs.readFile(store.statePath)).toEqual(before);
    expect(await fs.readdir(join(store.statePath, ".."))).toEqual(["run.json"]);
  });
  it("leaves complete readable new state after an interruption following rename", async () => {
    const store = await fixture(); await store.save(state());
    const original = fs.rename;
    vi.spyOn(fs, "rename").mockImplementationOnce(async (...args) => { await original(...args); throw new Error("after rename"); });
    await expect(store.save({ ...state(), issueTitle: "new" })).rejects.toThrow("after rename");
    expect((await store.load())?.issueTitle).toBe("new");
    expect(await fs.readdir(join(store.statePath, ".."))).toEqual(["run.json"]);
  });
});
