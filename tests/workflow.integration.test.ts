import { lstat, mkdir, mkdtemp, readFile, rm, writeFile, rename, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkflowRunner } from "../src/runner.js";
import { HarnessTimeoutError } from "../src/harness.js";
import { applyFinalizationRecords } from "../src/finalize.js";
import { runVerification } from "../src/verify.js";
import { StateStore } from "../src/state.js";
import type { OrchestratorConfig } from "../src/config.js";
import { DEFAULT_GITHUB_LIMITS, GitHubRequestError, GitHubTruncatedError, type CommentReference, type DecisionInspection, type DecisionNearMiss, type GitHubIssue, type GitHubPort, type PullRequestTarget } from "../src/github.js";
import { formatRunStatus } from "../src/status.js";
import type {
  ExecutionResult,
  PlanResult,
  ReviewResult,
  RefinementResult,
  RunState,
  SpecialVerificationResult,
  WorkflowState
} from "../src/types.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("workflow integration", () => {
  it("blocks a directory swap inside record application without outside writes", async () => {
    const fixture = await createFixture();
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const outside = join(fixture.root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "BACKLOG.md"), "outside backlog");
    await writeFile(join(outside, "CHANGELOG.md"), "outside changelog");
    const applyRecords: typeof applyFinalizationRecords = async (records) => {
      const docs = join(records.repositoryRoot, "docs");
      await rename(docs, `${docs}-original`);
      await symlink(outside, docs);
      await applyFinalizationRecords(records);
    };
    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore, applyRecords }).runNext();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect((await stateStore.load())?.blockedReason).toContain("boundary check failed");
    expect(await readFile(join(outside, "BACKLOG.md"), "utf8")).toBe("outside backlog");
    expect(await readFile(join(outside, "CHANGELOG.md"), "utf8")).toBe("outside changelog");
    expect(github.createdPullRequests).toEqual([]);
  });
  it("blocks finalization when the worktree .git pointer is swapped after review", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    // Decoy holding the reviewed commit under the run's branch: an unbound
    // finalization would commit into it and push it to the decoy origin.
    const decoyPath = join(fixture.root, "decoy");
    const decoyOrigin = join(fixture.root, "decoy-origin.git");
    await git(fixture.root, ["init", "--bare", decoyOrigin]);
    await mkdir(decoyPath, { recursive: true });
    await git(decoyPath, ["init", "-b", "main"]);
    await git(decoyPath, ["config", "user.email", "decoy@example.test"]);
    await git(decoyPath, ["config", "user.name", "Decoy"]);
    await writeFile(join(decoyPath, "decoy.txt"), "decoy\n", "utf8");
    await git(decoyPath, ["add", "-A"]);
    await git(decoyPath, ["commit", "-m", "decoy fixture"]);
    await git(decoyPath, ["remote", "add", "origin", decoyOrigin]);
    await git(decoyPath, ["push", "-u", "origin", "main"]);
    const decoyHead = (await execa("git", ["rev-parse", "HEAD"], { cwd: decoyPath })).stdout.trim();
    const decoyCount = (await execa("git", ["rev-list", "--count", "HEAD"], { cwd: decoyPath })).stdout.trim();
    let swapped = false;
    const verify: typeof runVerification = async (cwd, commands, limits) => {
      const result = await runVerification(cwd, commands, limits);
      // Final verification is the only deterministic verification that
      // observes a reviewed SHA; earlier calls delegate untouched.
      const state = await stateStore.load();
      if (result.passed && state?.reviewedSha && !swapped) {
        swapped = true;
        const head = (await execa("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim();
        expect(head).toBe(state.reviewedSha);
        const marker = join(cwd, ".git");
        expect((await lstat(marker)).isFile()).toBe(true);
        await git(decoyPath, ["fetch", cwd, `${state.branch}:${state.branch}`]);
        await writeFile(marker, `gitdir: ${join(decoyPath, ".git")}\n`, "utf8");
      }
      return result;
    };
    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore, verify }).runNext();
    expect(swapped).toBe(true);
    const state = await stateStore.load();
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("identity check failed");
    // Decoy untouched: same HEAD/count, no issue branch pushed to either origin.
    expect((await execa("git", ["rev-parse", "HEAD"], { cwd: decoyPath })).stdout.trim()).toBe(decoyHead);
    expect((await execa("git", ["rev-list", "--count", "HEAD"], { cwd: decoyPath })).stdout.trim()).toBe(decoyCount);
    expect((await execa("git", ["branch", "--list", "issue/*"], { cwd: decoyOrigin })).stdout.trim()).toBe("");
    expect((await execa("git", ["branch", "--list", "issue/*"], { cwd: join(fixture.root, "origin.git") })).stdout.trim()).toBe("");
    expect(github.createdPullRequests).toEqual([]);
    expect(github.comments.some((comment) => comment.includes("Workflow blocked"))).toBe(true);
  });
  it("blocks rather than throws when records change during finalization", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const applyRecords: typeof applyFinalizationRecords = async (records) => {
      const tampered = `${await readFile(records.backlogPath, "utf8")}\n# external edit\n`;
      await writeFile(records.backlogPath, tampered, "utf8");
      await applyFinalizationRecords(records);
    };
    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore, applyRecords }).runNext();
    const state = await stateStore.load();
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("boundary check failed");
    expect(github.createdPullRequests).toEqual([]);
  });
  it("runs a normal issue through review remediation and finalization", async () => {
    const fixture = await createFixture();
    fixture.config.validation = [[process.execPath, "-e", "process.exit(0)"]];
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ reviewDefectFirst: true });
    const github = new FakeGitHub(fixture.issue);

    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runNext();
    const state = await stateStore.load();

    expect(state?.state).toBe("READY_TO_MERGE");
    expect(state?.pullRequest).toEqual({ number: 101, url: "https://example.test/pulls/101" });
    expect(stateStore.transitions).toEqual([
      "PLANNING",
      "IMPLEMENTING",
      "VERIFYING",
      "REVIEWING",
      "FIXING",
      "VERIFYING",
      "REVIEWING",
      "FINAL_VERIFY",
      "FINALIZING",
      "READY_TO_MERGE"
    ]);
    expect(harness.calls).toEqual(["plan", "implement", "review", "remediate", "review"]);
    expect(state?.reviews.filter((record) => record.result.verdict === "PASS")).toHaveLength(1);
    expect(state?.reviews.at(-1)?.commitSha).toBe(state?.reviewedSha);
    expect(state?.implementationSha).toBe(state?.reviewedSha);
    expect(state?.finalSha).not.toBe(state?.reviewedSha);
    expect(state?.worktreePath).toBeDefined();
    expect(await readFile(join(state!.worktreePath!, "docs", "BACKLOG.md"), "utf8")).toContain(
      "- [x] #42 — Integration fixture"
    );
    expect(await readFile(join(state!.worktreePath!, "docs", "CHANGELOG.md"), "utf8")).toContain(
      "Implemented [#42 — Integration fixture]"
    );
    expect(await readFile(join(fixture.root, "repo", "docs", "BACKLOG.md"), "utf8")).toContain(
      "- [ ] #42 — Integration fixture"
    );
    expect(github.createdPullRequests).toHaveLength(1);
    expect(github.comments.some((comment) => comment.includes("ready for owner review"))).toBe(true);
  });

  it("blocks on output-limit overflow without scheduling remediation", async () => {
    const fixture = await createFixture();
    fixture.config.validation = ["pnpm test"];
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness();
    const github = new FakeGitHub(fixture.issue);
    const verify: typeof runVerification = async () => ({
      passed: false,
      checks: [{ command: "pnpm test", passed: false, output: "truncated output", failure: "output-limit", truncated: true }]
    });

    await new WorkflowRunner(fixture.config, { github, harness, stateStore, verify }).runNext();
    const state = await stateStore.load();

    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("pnpm test");
    expect(state?.blockedReason).toContain("1048576 bytes");
    expect(state?.blockedReason).toContain("commandLimits.maxOutputBytes");
    expect(state?.blockedReason).toContain("No remediation");
    expect(state?.verificationRemediationCycle).toBe(0);
    expect(state?.pendingRemediationFindings ?? []).toEqual([]);
    expect(harness.calls).toEqual(["plan", "implement"]);
    expect(stateStore.transitions).toContain("VERIFYING");
    expect(stateStore.transitions).not.toContain("FIXING");
    expect(github.createdPullRequests).toEqual([]);
    const status = formatRunStatus(state!);
    expect(status).toContain("output-limit");
    expect(status).toContain("1048576 bytes");
  });

  it("routes a genuinely failing command to remediation", async () => {
    const fixture = await createFixture();
    fixture.config.validation = ["pnpm test"];
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness();
    const github = new FakeGitHub(fixture.issue);
    let calls = 0;
    const verify: typeof runVerification = async () => {
      calls += 1;
      if (calls === 1) {
        return { passed: false, checks: [{ command: "pnpm test", passed: false, output: "test failed", failure: "nonzero-exit", exitCode: 1 }] };
      }
      return { passed: true, checks: [{ command: "pnpm test", passed: true, output: "ok" }] };
    };

    await new WorkflowRunner(fixture.config, { github, harness, stateStore, verify }).runNext();
    const state = await stateStore.load();

    expect(state?.state).toBe("READY_TO_MERGE");
    expect(harness.calls).toContain("remediate");
    expect(state?.verificationRemediationCycle).toBe(1);
    expect(state?.verification?.passed).toBe(true);
  });

  it("pauses for an owner decision and resumes the same run", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ planNeedsOwner: true });
    const github = new FakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    expect((await stateStore.load())?.state).toBe("WAITING_FOR_OWNER");
    expect(github.comments.some((comment) => comment.includes("Owner decision required"))).toBe(true);

    github.decision = "Use the documented repository convention.";
    await runner.resume();
    const state = await stateStore.load();

    expect(state?.state).toBe("READY_TO_MERGE");
    expect(state?.ownerDecisions).toHaveLength(1);
    expect(state?.ownerDecisions[0]?.answer).toBe("Use the documented repository convention.");
    expect(stateStore.transitions).toContain("WAITING_FOR_OWNER");
    expect(harness.calls).toEqual(["plan", "implement", "review"]);
  });

  it("persists a non-watch near-miss once, reports each watch observation, and clears it on acceptance", async () => {
    const fixture = await createFixture();
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ planNeedsOwner: true });
    const github = new FakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });
    await runner.runNext();
    const request = (await stateStore.load())!.pendingDecisionComment!;
    expect(github.comments.join("\n")).toContain("literal space before a nonempty answer");
    expect(github.comments.join("\n")).toContain("Editing can fix syntax");
    const commentCount = github.comments.length;
    github.nearMiss = { id: request.id + 1, author: "other", createdAt: request.createdAt, reason: "wrong-account" };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(runner.resume()).rejects.toThrow("Seen a decision-like reply that was not accepted");
      expect(log.mock.calls.flat().join("\n")).not.toContain("Seen a decision-like reply");
      const waiting = (await stateStore.load())!;
      expect(waiting.state).toBe("WAITING_FOR_OWNER");
      expect(waiting.pendingDecisionComment).toEqual(request);
      expect(waiting.lastDecisionNearMiss).toMatchObject({ commentId: request.id + 1, reason: "wrong-account", author: "other" });
      expect(harness.calls).toEqual(["plan"]);
      expect(github.comments).toHaveLength(commentCount);
      await expect(runner.resume()).rejects.toThrow("wrong-account");
      expect((await stateStore.load())!.lastDecisionNearMiss).toEqual(waiting.lastDecisionNearMiss);
      let polls = 0;
      github.onDecisionLookup = () => { if (++polls === 3) github.decision = "Approved"; };
      await runner.resume({ watch: true, pollSeconds: 0.001 });
      expect(log.mock.calls.flat().filter((line) => String(line).includes("Seen a decision-like reply"))).toHaveLength(2);
      expect(github.decisionLookups).toEqual(Array.from({ length: 5 }, () => ({ since: request.createdAt, requestId: request.id })));
      const completed = (await stateStore.load())!;
      expect(completed.lastDecisionNearMiss).toBeUndefined();
      expect(completed.ownerDecisions[0]?.answer).toBe("Approved");
      expect(completed.state).toBe("READY_TO_MERGE");
    } finally {
      log.mockRestore();
    }
  });

  it("preserves an explicit review requirement when the issue is weakened while paused", async () => {
    const fixture = await createFixture({
      issueBody: "## Workflow requirements\n- Fresh independent review: Yes\n",
      workflowDefaults: { freshIndependentReview: false }
    });
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ planNeedsOwner: true });
    const github = new FakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    fixture.issue.body = "";
    github.decision = "Use the documented repository convention.";
    await runner.resume();

    const state = await stateStore.load();
    expect(state?.policy.requirements.freshIndependentReview).toBe(true);
    expect(harness.calls).toEqual(["plan", "implement", "review"]);
    expect(state?.reviews.some((record) => record.kind === "independent" && record.result.verdict === "PASS")).toBe(true);
  });

  it("keeps truncated owner lookup at the owner gate across resume", async () => {
    const fixture = await createFixture();
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ planNeedsOwner: true });
    const github = new FakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });
    await runner.runNext();
    const request = (await stateStore.load())!.pendingDecisionComment;
    github.decisionError = new GitHubTruncatedError("decision lookup", 300, DEFAULT_GITHUB_LIMITS);
    await expect(runner.resume()).rejects.toThrow("bounded lookup");
    expect((await stateStore.load())?.state).toBe("WAITING_FOR_OWNER");
    expect(formatRunStatus((await stateStore.load())!)).toContain("Last GitHub failure: GitHub API decision lookup");
    github.decisionError = undefined;
    await expect(runner.resume()).rejects.toThrow("No owner");
    expect(harness.calls).toEqual(["plan"]);
    expect((await stateStore.load())?.pendingDecisionComment).toEqual(request);
    github.decision = "Approved";
    await runner.resume();
    expect((await stateStore.load())?.state).toBe("READY_TO_MERGE");
  });

  it("recovers a legacy blocked pending gate without implementation or a guessed request", async () => {
    const fixture = await createFixture();
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ planNeedsOwner: true });
    const github = new FakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });
    await runner.runNext();
    await stateStore.save({ ...(await stateStore.load())!, state: "BLOCKED", blockedReason: "legacy truncation", pendingDecisionComment: undefined });
    github.decision = "stale answer";
    await expect(runner.resume()).rejects.toThrow("no durable GitHub request identity");
    expect(harness.calls).toEqual(["plan"]);
    expect(github.decisionLookups).toEqual([]);
  });

  it("resumes with the server request boundary and waits before repeating an empty observation", async () => {
    const fixture = await createFixture();
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness: new FakeHarness({ planNeedsOwner: true }), stateStore });
    await runner.runNext();
    const request = (await stateStore.load())!.pendingDecisionComment!;
    const pollTimes: number[] = [];
    github.onDecisionLookup = () => {
      pollTimes.push(Date.now());
      if (pollTimes.length === 2) github.decision = "Arrived during the previous response";
    };
    await runner.resume({ watch: true, pollSeconds: 0.05 });
    expect(github.decisionLookups).toEqual([
      { since: request.createdAt, requestId: request.id },
      { since: request.createdAt, requestId: request.id }
    ]);
    expect(pollTimes[1]! - pollTimes[0]!).toBeGreaterThanOrEqual(40);
    expect((await stateStore.load())?.ownerDecisions).toHaveLength(1);
  });

  it("persists rate-limit failure without losing finalization recovery", async () => {
    const fixture = await createFixture();
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    github.publicationError = new GitHubRequestError("GitHub API PR lookup failed after 2 attempt(s): rate-limited; retry later or check quota.");
    const harness = new FakeHarness();
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });
    await expect(runner.runNext()).rejects.toThrow("rate-limited");
    const saved = (await stateStore.load())!;
    expect(saved.state).toBe("FINALIZING");
    expect(saved.finalSha).toBeDefined();
    expect(formatRunStatus(saved)).toContain("rate-limited");
    github.publicationError = undefined;
    github.existingPullRequest = { number: 202, url: "https://example.test/pulls/202" };
    await runner.resume();
    expect((await stateStore.load())?.state).toBe("READY_TO_MERGE");
    expect((await stateStore.load())?.finalSha).toBe(saved.finalSha);
    expect(github.createdPullRequests).toHaveLength(0);
    expect(harness.calls).toEqual(["plan", "implement", "review"]);
    expect(github.publicationTargets).toEqual([{ head: saved.branch, base: "main" }, { head: saved.branch, base: "main" }]);
  });

  it("blocks a closed issue during preflight without creating a worktree", async () => {
    const fixture = await createFixture({ issueState: "closed" });
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness();
    const github = new FakeGitHub(fixture.issue);

    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runNext();
    const state = await stateStore.load();

    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("not open");
    expect(state?.worktreePath).toBeUndefined();
    expect(harness.calls).toEqual([]);
    expect(github.createdPullRequests).toHaveLength(0);
    expect(github.comments).toEqual([]);
  });

  it("runs an explicitly selected issue without consulting backlog order", async () => {
    const fixture = await createFixture({
      backlog: "# Backlog\n\n- [ ] #41 — Earlier item\n- [ ] #42 — Explicit item\n",
      issues: [
        { number: 41, title: "Earlier item", body: "", state: "open" },
        { number: 42, title: "Explicit item", body: "", state: "open" }
      ]
    });
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issues);

    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore }).runIssue(42);

    expect((await stateStore.load())?.state).toBe("READY_TO_MERGE");
    expect((await stateStore.load())?.issueNumber).toBe(42);
    expect(github.fetchedIssues).toEqual([42]);
    expect(await readFile(join((await stateStore.load())!.worktreePath!, "docs", "BACKLOG.md"), "utf8")).toContain(
      "- [x] #42 — Explicit item"
    );
  });

  it("runNext still selects the first incomplete backlog row", async () => {
    const fixture = await createFixture({
      backlog: "# Backlog\n\n- [ ] #41 — First item\n- [ ] #42 — Later item\n",
      issues: [
        { number: 41, title: "First item", body: "", state: "open" },
        { number: 42, title: "Later item", body: "", state: "open" }
      ]
    });
    const github = new FakeGitHub(fixture.issues);
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));

    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore }).runNext();

    expect(github.fetchedIssues).toEqual([41]);
  });

  it("allows an explicitly selected issue with an already-completed backlog row", async () => {
    const fixture = await createFixture({ backlog: "# Backlog\n\n- [x] #42 — Integration fixture\n" });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness();
    await new WorkflowRunner(fixture.config, { github: new FakeGitHub(fixture.issue), harness, stateStore }).runIssue(42);
    const state = await stateStore.load();
    expect(state?.state).toBe("READY_TO_MERGE");
    expect(harness.calls).toEqual(["plan", "implement", "review"]);
    expect(await readFile(join(state!.worktreePath!, "docs", "BACKLOG.md"), "utf8")).toContain("- [x] #42 — Integration fixture");
  });

  it("blocks an explicitly selected issue when a dependency is unmet", async () => {
    const fixture = await createFixture({
      backlog: "# Backlog\n\n- [ ] #42 — Explicit item\n",
      issues: [
        {
          number: 42,
          title: "Explicit item",
          body: "## Dependencies / blocked by\n- Blocked by #41\n",
          state: "open"
        },
        { number: 41, title: "Dependency", body: "", state: "open" }
      ]
    });
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness();
    const github = new FakeGitHub(fixture.issues);

    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runIssue(42);

    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect((await stateStore.load())?.blockedReason).toContain("Dependency #41 is still open");
    expect(harness.calls).toEqual([]);
  });

  it("rechecks a failed dependency API lookup before any implementation on resume", async () => {
    const fixture = await createFixture({ issueBody: "## Dependencies / blocked by\n- Blocked by #41\n" });
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const harness = new FakeHarness();
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });
    await runner.runNext();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect((await stateStore.load())?.blockedReason).toContain("Could not check dependency #41");
    await runner.resume();
    expect(github.fetchedIssues.filter((number) => number === 41)).toHaveLength(2);
    expect(harness.calls).toEqual([]);
  });

  it("blocks ambiguous partial implementation writes on resume", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ implementationCrash: true });
    const github = new FakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await expect(runner.runNext()).rejects.toThrow("implementation process interrupted");
    expect((await stateStore.load())?.state).toBe("IMPLEMENTING");
    await runner.resume();

    const state = await stateStore.load();
    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toContain("uncommitted changes");
    expect(harness.calls).toEqual(["plan", "implement"]);
    expect(github.createdPullRequests).toHaveLength(0);

    await runner.resume();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect((await stateStore.load())?.blockedReason).toContain("still dirty");
    expect(harness.calls).toEqual(["plan", "implement"]);
  });

  it("resumes after final verification interruption", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    let verificationCalls = 0;
    let interrupted = false;
    const verify: typeof runVerification = async (cwd, commands) => {
      verificationCalls += 1;
      if (verificationCalls === 2 && !interrupted) {
        interrupted = true;
        throw new Error("final verification interrupted");
      }
      return runVerification(cwd, commands);
    };

    const interruptedRunner = new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore, verify });
    await expect(interruptedRunner.runNext()).rejects.toThrow("final verification interrupted");
    expect((await stateStore.load())?.state).toBe("FINAL_VERIFY");
    expect(github.createdPullRequests).toHaveLength(0);

    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore, verify }).resume();
    expect((await stateStore.load())?.state).toBe("READY_TO_MERGE");
    expect(verificationCalls).toBe(3);
  });

  it("repairs a partially applied record update on resume", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    let interrupted = true;
    const applyRecords = async (records: Parameters<typeof applyFinalizationRecords>[0]) => {
      if (interrupted) {
        interrupted = false;
        await writeFile(records.backlogPath, records.backlog, "utf8");
        throw new Error("record application interrupted");
      }
      return applyFinalizationRecords(records);
    };

    await expect(new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore, applyRecords }).runNext()).rejects.toThrow("record application interrupted");
    expect((await stateStore.load())?.state).toBe("FINALIZING");
    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore }).resume();

    const state = await stateStore.load();
    expect(state?.state).toBe("READY_TO_MERGE");
    const changelog = await readFile(join(state!.worktreePath!, "docs", "CHANGELOG.md"), "utf8");
    expect(changelog.match(/issues\/42/g)).toHaveLength(1);
  });

  it("retries the exact final SHA after a push interruption", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    let pushes = 0;
    const git = {
      pushBranch: async () => {
        pushes += 1;
        if (pushes === 1) throw new Error("push interrupted");
      }
    };
    const runner = new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore, git });
    await expect(runner.runNext()).rejects.toThrow("push interrupted");
    const finalSha = (await stateStore.load())?.finalSha;
    expect(finalSha).toBeDefined();
    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore, git }).resume();
    expect((await stateStore.load())?.finalSha).toBe(finalSha);
    expect(pushes).toBe(2);
  });

  it("reuses a PR after an ambiguous creation result", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    github.failPullRequestCreation = true;
    await expect(new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore }).runNext()).rejects.toThrow("PR creation interrupted");
    const finalSha = (await stateStore.load())?.finalSha;
    github.failPullRequestCreation = false;
    github.existingPullRequest = { number: 202, url: "https://example.test/pulls/202" };
    await new WorkflowRunner(fixture.config, { github, harness: new FakeHarness(), stateStore }).resume();
    expect((await stateStore.load())?.state).toBe("READY_TO_MERGE");
    expect((await stateStore.load())?.finalSha).toBe(finalSha);
    expect(github.createdPullRequests).toHaveLength(0);
    expect((await stateStore.load())?.pullRequest).toEqual(github.existingPullRequest);
  });

  it("blocks an attribution match in the execution summary and recovers with --corrected-summary", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const harness = new FakeHarness({ implementationSummary: "Implemented by Codex." });
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toContain("forbidden internal attribution");
    expect(blocked?.reviewedSha).toBeDefined();
    expect(formatRunStatus(blocked!)).toContain("--corrected-summary");
    expect(github.createdPullRequests).toHaveLength(0);

    // Resume without a correction stays blocked instead of throwing or
    // leaving FINALIZING without a blocker.
    await runner.resume();
    const stillBlocked = await stateStore.load();
    expect(stillBlocked?.state).toBe("BLOCKED");
    expect(stillBlocked?.blockedReason).toContain("forbidden internal attribution");

    const reviewedSha = blocked?.reviewedSha;
    const callsBefore = harness.calls.length;
    await runner.resume({ correctedSummary: "Delivered the fixture change in product terms." });

    const recovered = await stateStore.load();
    expect(recovered?.state).toBe("READY_TO_MERGE");
    expect(recovered?.reviewedSha).toBe(reviewedSha);
    expect(recovered?.correctedSummary).toBe("Delivered the fixture change in product terms.");
    expect(recovered?.execution?.summary).toBe("Implemented by Codex.");
    expect(harness.calls).toHaveLength(callsBefore);
    expect(github.createdPullRequests).toHaveLength(1);
    expect(await readFile(join(recovered!.worktreePath!, "docs", "CHANGELOG.md"), "utf8")).toContain(
      "Delivered the fixture change in product terms."
    );
  });

  it("blocks an attribution match in the issue title and recovers after rename", async () => {
    const fixture = await createFixture({
      issues: [{ number: 42, title: "Implemented by Codex", body: "", state: "open" }]
    });
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const harness = new FakeHarness();
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toContain("forbidden internal attribution");
    expect(blocked?.blockedReason).toContain('"Implemented by Codex"');
    expect(formatRunStatus(blocked!)).toContain("Implemented by Codex");
    expect(formatRunStatus(blocked!)).toContain("Rename the issue to remove the offending attribution, then run resume.");
    expect(blocked?.worktreePath).toBeUndefined();
    expect(harness.calls).toEqual([]);
    expect(github.createdPullRequests).toHaveLength(0);
    expect(github.comments).toEqual([]);

    // A bare retry stays blocked before any harness or worktree action.
    await runner.resume();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect((await stateStore.load())?.blockedReason).toContain("forbidden internal attribution");
    expect(harness.calls).toEqual([]);
    expect(github.comments).toEqual([]);

    fixture.issue.title = "Clean product outcome";
    const callsBefore = harness.calls.length;
    await runner.resume();

    const recovered = await stateStore.load();
    expect(recovered?.state).toBe("READY_TO_MERGE");
    expect(blocked?.reviewedSha).toBeUndefined();
    expect(callsBefore).toBe(0);
    expect(harness.calls).toEqual(["plan", "implement", "review"]);
    expect(github.createdPullRequests).toHaveLength(1);
  });

  it("blocks a missing backlog row and recovers after the row is restored", async () => {
    const fixture = await createFixture({ backlog: "# Backlog\n\n- [ ] #99 — Other\n" });
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const harness = new FakeHarness();
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runIssue(42);
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toContain("Backlog row for #42 not found");
    expect(blocked?.blockedReason).toContain('docs/BACKLOG.md');
    expect(blocked?.blockedReason).toContain('"- [ ] #42 — ..."');
    expect(formatRunStatus(blocked!)).toContain("backlog row");
    expect(blocked?.worktreePath).toBeUndefined();
    expect(harness.calls).toEqual([]);
    expect(github.createdPullRequests).toHaveLength(0);
    expect(github.comments).toEqual([]);

    // A bare retry stays blocked before any harness or worktree action.
    await runner.resume();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect((await stateStore.load())?.blockedReason).toContain("Backlog row for #42 not found");
    expect(harness.calls).toEqual([]);
    expect(github.comments).toEqual([]);

    // Restore the row in the base repo and commit it to preserve the clean
    // preflight boundary before resuming.
    const baseBacklog = join(fixture.config.repositoryPath, "docs", "BACKLOG.md");
    await writeFile(baseBacklog, `${await readFile(baseBacklog, "utf8")}- [ ] #42 — Integration fixture\n`, "utf8");
    await git(fixture.config.repositoryPath, ["add", "docs/BACKLOG.md"]);
    await git(fixture.config.repositoryPath, ["commit", "-m", "Restore issue backlog row"]);
    await git(fixture.config.repositoryPath, ["push", "origin", "main"]);
    await runner.resume();

    const recovered = await stateStore.load();
    expect(recovered?.state).toBe("READY_TO_MERGE");
    expect(blocked?.reviewedSha).toBeUndefined();
    expect(harness.calls).toEqual(["plan", "implement", "review"]);
    expect(github.createdPullRequests).toHaveLength(1);
    expect(await readFile(join(recovered!.worktreePath!, "docs", "BACKLOG.md"), "utf8")).toContain(
      "- [x] #42 — Integration fixture"
    );
  });

  it("blocks before planning if the row exists only in a clean unpushed local base commit", async () => {
    const fixture = await createFixture({ backlog: "# Backlog\n\n- [ ] #99 — Other\n" });
    const backlogPath = join(fixture.config.repositoryPath, "docs", "BACKLOG.md");
    await writeFile(backlogPath, "# Backlog\n\n- [ ] #99 — Other\n- [ ] #42 — Local only\n");
    await git(fixture.config.repositoryPath, ["add", "docs/BACKLOG.md"]);
    await git(fixture.config.repositoryPath, ["commit", "-m", "Add local issue row"]);
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const harness = new FakeHarness();

    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runIssue(42);
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toContain("Backlog row for #42 not found in docs/BACKLOG.md");
    expect(blocked?.worktreePath).toBeUndefined();
    expect(harness.calls).toEqual([]);
    expect(github.comments).toEqual([]);
  });

  it("rechecks a remote base that advances after preflight before creating the worktree", async () => {
    const fixture = await createFixture();
    const stateStore = new StateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const harness = new FakeHarness();
    const plan = harness.plan.bind(harness);
    harness.plan = async () => {
      await writeFile(join(fixture.config.repositoryPath, "docs", "BACKLOG.md"), "# Backlog\n\n- [ ] #99 — Other\n");
      await git(fixture.config.repositoryPath, ["add", "docs/BACKLOG.md"]);
      await git(fixture.config.repositoryPath, ["commit", "-m", "Advance remote without issue row"]);
      await git(fixture.config.repositoryPath, ["push", "origin", "main"]);
      return plan();
    };

    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runIssue(42);
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toContain("Backlog row for #42 not found");
    expect(blocked?.worktreePath).toBeDefined(); // reserved destination, never created
    expect(harness.calls).toEqual(["plan"]);
    expect(github.comments).toEqual([]);
  });

  it("blocks a record-content failure during record application and recovers on resume", async () => {
    const fixture = await createFixture();
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const github = new FakeGitHub(fixture.issue);
    const harness = new FakeHarness();
    let failOnce = true;
    const applyRecords: typeof applyFinalizationRecords = async (records) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("Public history contains forbidden internal attribution (harness/model/agent attribution). Rewrite the completion text in product/implementation terms.");
      }
      return applyFinalizationRecords(records);
    };
    await new WorkflowRunner(fixture.config, { github, harness, stateStore, applyRecords }).runNext();

    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toContain("forbidden internal attribution");
    expect(blocked?.finalSha).toBeUndefined();
    expect(formatRunStatus(blocked!)).toContain("--corrected-summary");
    expect(github.createdPullRequests).toHaveLength(0);

    const callsBefore = harness.calls.length;
    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).resume();

    const recovered = await stateStore.load();
    expect(recovered?.state).toBe("READY_TO_MERGE");
    expect(recovered?.reviewedSha).toBe(blocked?.reviewedSha);
    expect(harness.calls).toHaveLength(callsBefore);
    expect(github.createdPullRequests).toHaveLength(1);
  });

  it("blocks cleanly on a read-only harness timeout without SHA recovery", async () => {
    const fixture = await createFixture();
    fixture.config.validation = [[process.execPath, "-e", "process.exit(0)"]];
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ planTimeoutOnce: true });
    const github = new FakeGitHub(fixture.issue);

    await new WorkflowRunner(fixture.config, { github, harness, stateStore }).runNext();
    const state = await stateStore.load();

    expect(state?.state).toBe("BLOCKED");
    expect(state?.blockedReason).toMatch(/timed out/i);
    expect(state?.rejectedWrite).toBeUndefined();
    expect(state?.plan).toBeUndefined();
    expect(harness.calls).toEqual(["plan"]);
    expect(github.createdPullRequests).toEqual([]);
  });

  it("routes a write-capable harness timeout through rejected-write recovery", async () => {
    const fixture = await createFixture();
    fixture.config.validation = [[process.execPath, "-e", "process.exit(0)"]];
    const stateStore = new RecordingStateStore(join(fixture.root, "state", "run.json"));
    const harness = new FakeHarness({ implementTimeoutOnce: true });
    const github = new FakeGitHub(fixture.issue);
    const runner = new WorkflowRunner(fixture.config, { github, harness, stateStore });

    await runner.runNext();
    const blocked = await stateStore.load();
    expect(blocked?.state).toBe("BLOCKED");
    expect(blocked?.blockedReason).toMatch(/timed out/i);
    expect(blocked?.rejectedWrite?.stage).toBe("implementation");
    const headBefore = blocked?.rejectedWrite?.headBefore;
    expect(headBefore).toBeTruthy();
    expect(harness.calls).toEqual(["plan", "implement"]);

    // Resume without recovery must not invoke another worker.
    await runner.resume();
    expect((await stateStore.load())?.state).toBe("BLOCKED");
    expect(harness.calls).toEqual(["plan", "implement"]);

    // Reset to the pre-call HEAD plus a clean tree permits the retry, which
    // then completes the run.
    const worktree = (await stateStore.load())!.worktreePath!;
    await rm(join(worktree, "partial.txt"), { force: true });
    await git(worktree, ["reset", "--hard", headBefore!]);
    await runner.resume();
    const done = await stateStore.load();
    expect(done?.state).toBe("READY_TO_MERGE");
    expect(done?.rejectedWrite).toBeUndefined();
    expect(harness.calls).toEqual(["plan", "implement", "implement", "review"]);
    expect(github.createdPullRequests).toHaveLength(1);
  });
});

class FakeGitHub implements GitHubPort {
  readonly comments: string[] = [];
  readonly createdPullRequests: Array<{ number: number; url: string }> = [];
  decision: string | null = null;
  decisionError?: Error;
  publicationError?: Error;
  onDecisionLookup?: () => void;
  readonly decisionLookups: Array<{ since?: string; requestId?: number }> = [];
  readonly publicationTargets: PullRequestTarget[] = [];
  failPullRequestCreation = false;
  existingPullRequest: { number: number; url: string } | null = null;

  readonly fetchedIssues: number[] = [];
  private readonly issueMap: Map<number, GitHubIssue>;

  constructor(issues: GitHubIssue | GitHubIssue[]) {
    const values = Array.isArray(issues) ? issues : [issues];
    this.issueMap = new Map(values.map((issue) => [issue.number, issue]));
  }

  async getIssue(issueNumber: number): Promise<GitHubIssue> {
    this.fetchedIssues.push(issueNumber);
    const issue = this.issueMap.get(issueNumber);
    if (!issue) throw new Error(`Unexpected issue #${issueNumber}`);
    return issue;
  }

  async comment(_issueNumber: number, body: string): Promise<CommentReference> {
    this.comments.push(body);
    return { id: this.comments.length, createdAt: "2026-01-01T00:00:00Z" };
  }

  async latestDecision(_issueNumber: number, since?: string, requestId?: number): Promise<string | null> {
    return (await this.inspectDecision(_issueNumber, since, requestId)).answer;
  }

  nearMiss: DecisionNearMiss | null = null;

  async inspectDecision(_issueNumber: number, since?: string, requestId?: number): Promise<DecisionInspection> {
    this.decisionLookups.push({ since, requestId });
    this.onDecisionLookup?.();
    if (this.decisionError) throw this.decisionError;
    return { answer: this.decision, nearMiss: this.decision ? null : this.nearMiss };
  }

  ownerType: "User" | "Organization" | "Other" = "User";
  ownerTypeError?: Error;

  async getRepositoryOwnerType(): Promise<"User" | "Organization" | "Other"> {
    if (this.ownerTypeError) throw this.ownerTypeError;
    return this.ownerType;
  }

  async findOpenPullRequestForIssue(_issueNumber: number, target?: PullRequestTarget): Promise<{ number: number; url: string } | null> {
    if (target) {
      this.publicationTargets.push(target);
      if (this.publicationError) throw this.publicationError;
    }
    return this.existingPullRequest;
  }

  async createPullRequest(): Promise<{ number: number; url: string }> {
    if (this.failPullRequestCreation) throw new Error("PR creation interrupted");
    const pullRequest = { number: 101, url: "https://example.test/pulls/101" };
    this.createdPullRequests.push(pullRequest);
    return pullRequest;
  }
}

class FakeHarness {
  readonly calls: string[] = [];
  private reviewCalls = 0;
  private planTimedOut = false;
  private implementTimedOut = false;

  constructor(private readonly options: { reviewDefectFirst?: boolean; planNeedsOwner?: boolean; implementationCrash?: boolean; implementationSummary?: string; planTimeoutOnce?: boolean; implementTimeoutOnce?: boolean } = {}) {}

  async refine(): Promise<RefinementResult> {
    throw new Error("refinement is not used by workflow tests");
  }

  async plan(): Promise<PlanResult> {
    this.calls.push("plan");
    if (this.options.planTimeoutOnce && !this.planTimedOut) {
      this.planTimedOut = true;
      throw new HarnessTimeoutError("plan", 1);
    }
    if (this.options.planNeedsOwner) {
      return {
        status: "NEEDS_OWNER",
        plan: ["Implement the fixture change."],
        affectedAreas: ["fixture"],
        risks: [],
        verificationPlan: [],
        decision: {
          category: "architecture",
          question: "Which documented convention should the fixture use?",
          recommendation: "Use the repository convention.",
          durability: "issue-only"
        }
      };
    }
    return {
      status: "READY",
      plan: ["Implement the fixture change."],
      affectedAreas: ["fixture"],
      risks: [],
      verificationPlan: []
    };
  }

  async implement(cwd: string): Promise<ExecutionResult> {
    this.calls.push("implement");
    if (this.options.implementTimeoutOnce && !this.implementTimedOut) {
      this.implementTimedOut = true;
      await writeFile(join(cwd, "partial.txt"), "partial\n", "utf8");
      throw new HarnessTimeoutError("implement", 1);
    }
    await writeFile(join(cwd, "implementation.txt"), "implemented\n", "utf8");
    if (this.options.implementationCrash) throw new Error("implementation process interrupted");
    return { status: "COMPLETED", summary: this.options.implementationSummary ?? "Implemented the fixture change.", validation: [], risks: [] };
  }

  async review(): Promise<ReviewResult> {
    this.calls.push("review");
    this.reviewCalls += 1;
    if (this.options.reviewDefectFirst && this.reviewCalls === 1) {
      return {
        verdict: "FAIL",
        findings: [{
          severity: "DEFECT",
          title: "Fixture needs remediation",
          evidence: "The fixture is intentionally incomplete.",
          requirement: "The integration fixture must contain the remediation marker."
        }]
      };
    }
    return { verdict: "PASS", findings: [] };
  }

  async remediate(cwd: string): Promise<ExecutionResult> {
    this.calls.push("remediate");
    await writeFile(join(cwd, "remediation.txt"), "remediated\n", "utf8");
    return { status: "COMPLETED", summary: "Remediated the fixture change.", validation: [], risks: [] };
  }

  async verify(): Promise<SpecialVerificationResult> {
    this.calls.push("verify");
    return { kind: "external-service", passed: true, evidence: ["fake verification"], findings: [] };
  }
}

class RecordingStateStore extends StateStore {
  readonly transitions: WorkflowState[] = [];

  override async transition(state: RunState, next: WorkflowState): Promise<RunState> {
    this.transitions.push(next);
    return super.transition(state, next);
  }
}

async function createFixture(options: {
  issueState?: string;
  issueBody?: string;
  backlog?: string;
  issues?: GitHubIssue[];
  workflowDefaults?: Record<string, unknown>;
} = {}): Promise<{ root: string; config: OrchestratorConfig; issue: GitHubIssue; issues: GitHubIssue[] }> {
  const root = await mkdtemp(join(tmpdir(), "dev-orchestrator-integration-"));
  temporaryDirectories.push(root);
  const repositoryPath = join(root, "repo");
  const remotePath = join(root, "origin.git");

  await mkdir(repositoryPath, { recursive: true });
  await git(root, ["init", "--bare", remotePath]);
  await git(repositoryPath, ["init", "-b", "main"]);
  await git(repositoryPath, ["config", "user.email", "integration@example.test"]);
  await git(repositoryPath, ["config", "user.name", "Integration Test"]);
  await mkdir(join(repositoryPath, "docs"), { recursive: true });
  await writeFile(
    join(repositoryPath, "docs", "BACKLOG.md"),
    options.backlog ?? "# Backlog\n\n- [ ] #42 — Integration fixture\n",
    "utf8"
  );
  await writeFile(join(repositoryPath, "docs", "CHANGELOG.md"), "# Changelog\n\n## Unreleased\n", "utf8");
  await writeFile(join(repositoryPath, "README.md"), "Integration fixture\n", "utf8");
  await git(repositoryPath, ["add", "-A"]);
  await git(repositoryPath, ["commit", "-m", "fixture: initial repository"]);
  await git(repositoryPath, ["remote", "add", "origin", remotePath]);
  await git(repositoryPath, ["push", "-u", "origin", "main"]);

  const issue: GitHubIssue = {
    number: 42,
    title: "Integration fixture",
    body: options.issueBody ?? "",
    state: options.issueState ?? "open"
  };
  const issues = options.issues ?? [issue];
  return {
    root,
    issue: issues[0] ?? issue,
    issues,
    config: {
      repository: "example/repository",
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: ["node -e \"process.exit(0)\""],
      workflowDefaults: options.workflowDefaults,
      preflight: { requiredEnv: [], commands: ["node --version"] },
      modelPolicy: {}
    }
  };
}

async function git(cwd: string, args: string[]): Promise<void> {
  await execa("git", args, { cwd });
}
