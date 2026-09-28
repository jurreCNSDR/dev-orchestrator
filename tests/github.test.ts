import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ExecutionScope, withinExecution } from "../src/execution-scope.js";
import type { Octokit } from "@octokit/rest";
import {
  DEFAULT_GITHUB_LIMITS,
  GitHubClient,
  GitHubRequestError,
  GitHubTruncatedError,
  describeDecisionNearMisses,
  formatDecisionNearMiss,
  matchOpenPullRequestForIssue,
  selectDecisionComment
} from "../src/github.js";
import { loadConfig } from "../src/config.js";

const OWNER = "owner";

interface CommentStub {
  id?: number;
  user: { login: string } | null;
  body: string;
  created_at: string;
  updated_at?: string;
}

interface PullStub {
  number: number;
  html_url: string;
  head: { ref: string; repo: { full_name: string } };
  base?: { ref: string; repo: { full_name: string } };
  body: string | null;
}

function comment(login: string, body: string, createdAt: string): CommentStub {
  return { user: { login }, body, created_at: createdAt };
}

function pull(number: number, head: string, body: string | null = null): PullStub {
  return { number, html_url: `https://example.test/pulls/${number}`, head: { ref: head, repo: { full_name: "owner/repo" } }, base: { ref: "main", repo: { full_name: "owner/repo" } }, body };
}

/** Minimal Octokit stub that emulates server-side pagination and `since`. */
class StubOctokit {
  readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  /** Countdown failures per method: each call consumes one entry while available. */
  readonly failures = new Map<string, unknown[]>();

  constructor(
    private readonly commentItems: CommentStub[] = [],
    private readonly pullItems: PullStub[] = [],
    private ownerType: string = "User"
  ) {}

  fail(method: string, errors: unknown[]): void {
    this.failures.set(method, [...errors]);
  }

  private nextFailure(method: string): unknown | undefined {
    const remaining = this.failures.get(method);
    if (remaining?.length) return remaining.shift();
    return undefined;
  }

  issues = {
    get: async (): Promise<{ data: { number: number; title: string; body: string; state: string } }> => {
      this.calls.push({ method: "get", params: {} });
      const failure = this.nextFailure("get");
      if (failure !== undefined) throw failure;
      return { data: { number: 13, title: "Fixture", body: "", state: "open" } };
    },
    createComment: async (): Promise<{ data: Record<string, never> }> => {
      this.calls.push({ method: "createComment", params: {} });
      const failure = this.nextFailure("createComment");
      if (failure !== undefined) throw failure;
      return { data: {} };
    },
    update: async (): Promise<{ data: Record<string, never> }> => {
      this.calls.push({ method: "update", params: {} });
      const failure = this.nextFailure("update");
      if (failure !== undefined) throw failure;
      return { data: {} };
    },
    listComments: async (params: {
      per_page: number;
      page?: number;
      since?: string;
    }): Promise<{ data: CommentStub[] }> => {
      this.calls.push({ method: "listComments", params: { ...params } });
      const failure = this.nextFailure("listComments");
      if (failure !== undefined) throw failure;
      const since = params.since ? new Date(params.since).getTime() : Number.NEGATIVE_INFINITY;
      // GitHub documents update-time filtering; live verification also showed
      // that a comment at the exact second supplied by `since` is included.
      const visible = this.commentItems.filter((item) => new Date(item.updated_at ?? item.created_at).getTime() >= since);
      const page = params.page ?? 1;
      const start = (page - 1) * params.per_page;
      return { data: visible.slice(start, start + params.per_page) };
    }
  };

  pulls = {
    list: async (params: { per_page: number; page?: number }): Promise<{ data: PullStub[] }> => {
      this.calls.push({ method: "pulls.list", params: { ...params } });
      const failure = this.nextFailure("pulls.list");
      if (failure !== undefined) throw failure;
      const page = params.page ?? 1;
      const start = (page - 1) * params.per_page;
      return { data: this.pullItems.slice(start, start + params.per_page) };
    },
    create: async (): Promise<never> => {
      this.calls.push({ method: "create", params: {} });
      throw this.nextFailure("create") ?? new Error("not stubbed");
    }
  };

  repos = {
    get: async (): Promise<{ data: { owner: { type: string } } }> => {
      this.calls.push({ method: "repos.get", params: {} });
      const failure = this.nextFailure("repos.get");
      if (failure !== undefined) throw failure;
      return { data: { owner: { type: this.ownerType } } };
    }
  };
}

function requestError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function client(stub: StubOctokit, limits?: { perPage?: number; maxPages?: number; maxRetries?: number; baseDelayMs?: number }, decisionOwner?: string): GitHubClient {
  return new GitHubClient(`${OWNER}/repo`, "test-token", { baseDelayMs: 0, ...limits }, {
    octokit: stub as unknown as Octokit,
    sleep: async () => undefined,
    ...(decisionOwner ? { decisionOwner } : {})
  });
}

function fillerComments(count: number, startMinutes = 0): CommentStub[] {
  return Array.from({ length: count }, (_, index) =>
    comment(OWNER, `filler ${index}`, new Date(Date.UTC(2026, 0, 1, 0, startMinutes + index)).toISOString())
  );
}

describe("decision near-miss diagnostics", () => {
  const anchor = "2026-01-01T00:05:00Z";
  const later = "2026-01-01T00:05:01Z";
  it.each([
    [OWNER, "/decision: private answer", later, "unrecognized-prefix"],
    [OWNER, "/decision\nprivate answer", later, "unrecognized-prefix"],
    [OWNER, "/decision\tprivate answer", later, "unrecognized-prefix"],
    [OWNER, "/decision", later, "unrecognized-prefix"],
    ["intruder", "/decision private answer", later, "wrong-account"],
    [OWNER, "/decision private answer", anchor, "not-strictly-later"]
  ])("diagnoses %s %s without exposing the answer", async (author, body, createdAt, reason) => {
    const stub = new StubOctokit([{ ...comment(author!, body!, createdAt!), id: 4 }]);
    const result = await client(stub).inspectDecision(31, anchor, 3);
    expect(result).toEqual({ answer: null, nearMiss: { id: 4, author, createdAt, reason } });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.params["since"]).toBe("2026-01-01T00:04:59.000Z");
    expect(JSON.stringify(result)).not.toContain("private answer");
    expect(formatDecisionNearMiss(result.nearMiss!, OWNER)).not.toContain("private answer");
  });

  it("keeps case-insensitive valid answers and syntax edits accepted in the shared window", async () => {
    const items = [{ ...comment(OWNER, "/decision: yes", later), id: 4 }];
    const stub = new StubOctokit(items), api = client(stub);
    expect((await api.inspectDecision(31, anchor, 3)).answer).toBeNull();
    items[0]!.body = "  /Decision YES  ";
    expect(await api.inspectDecision(31, anchor, 3)).toEqual({ answer: "YES", nearMiss: null });
    expect(stub.calls).toHaveLength(2);
    items[0]!.created_at = anchor;
    expect((await api.inspectDecision(31, anchor, 3)).nearMiss?.reason).toBe("not-strictly-later");
  });

  it("ignores chatter and historical IDs and honors a newer decider request", () => {
    const items = [
      { ...comment(OWNER, "/decision: historical", later), id: 2 },
      { ...comment(OWNER, "## Owner decision required", later), id: 5 },
      { ...comment(OWNER, "/decision yes", later), id: 6 },
      { ...comment(OWNER, "Thanks!", later), id: 7 },
      { ...comment(OWNER, "/decisionary", later), id: 8 }
    ];
    expect(describeDecisionNearMisses(items, OWNER, anchor, 3)).toEqual([
      { id: 6, author: OWNER, createdAt: later, reason: "not-strictly-later" }
    ]);
    expect(selectDecisionComment(items, OWNER, anchor, 3)).toBeNull();
  });

  it("bounds and sanitizes diagnostic metadata", () => {
    const misses = describeDecisionNearMisses([comment("evil\n" + "x".repeat(500), "/decision secret", later)], OWNER, anchor);
    expect(misses[0]?.author).toHaveLength(100);
    expect(misses[0]?.author).not.toContain("\n");
    expect(formatDecisionNearMiss(misses[0]!, OWNER)).not.toContain("secret");
  });

  it("fails closed when a near-miss is in a truncated window", async () => {
    const stub = new StubOctokit([
      comment(OWNER, "/decision: yes", later), comment(OWNER, "/decision accepted", later)
    ]);
    await expect(client(stub, { perPage: 1, maxPages: 1 }).inspectDecision(31, anchor)).rejects.toBeInstanceOf(GitHubTruncatedError);
    expect(stub.calls).toHaveLength(2);
  });
});

describe("bounded GitHub lookups", () => {
  it("sends since and selects only the owner decision after the request anchor", async () => {
    const stub = new StubOctokit([
      comment(OWNER, "/decision stale", "2026-01-01T00:00:00.000Z"),
      comment(OWNER, "## Owner decision required\nPick one.", "2026-01-01T00:01:00.000Z"),
      comment("intruder", "/decision hacked", "2026-01-01T00:02:00.000Z"),
      comment(OWNER, "/decision approve plan B", "2026-01-01T00:03:00.000Z")
    ]);
    const decision = await client(stub).latestDecision(13, "2025-12-31T00:00:00.000Z");
    expect(decision).toBe("approve plan B");
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.params["since"]).toBe("2025-12-30T23:59:59.000Z");
    expect(stub.calls[0]?.params["per_page"]).toBe(DEFAULT_GITHUB_LIMITS.perPage);
  });

  it("never accepts non-owner decisions", async () => {
    const stub = new StubOctokit([comment("intruder", "/decision hacked", "2026-01-01T00:00:00.000Z")]);
    expect(await client(stub).latestDecision(13)).toBeNull();
  });

  it("blocks instead of guessing when comments overflow the window", async () => {
    const stub = new StubOctokit(fillerComments(350));
    await expect(client(stub).latestDecision(13)).rejects.toBeInstanceOf(GitHubTruncatedError);
    // 3 full pages plus one existence probe, not 350 individual reads.
    expect(stub.calls).toHaveLength(4);
  });

  it("does not block on an exact page-multiple (empty probe proves completeness)", async () => {
    const comments = [
      ...fillerComments(299),
      comment(OWNER, "## Owner decision required", "2026-01-02T00:00:00.000Z"),
      comment(OWNER, "/decision go", "2026-01-02T00:01:00.000Z")
    ];
    expect(comments).toHaveLength(301);
    const stub = new StubOctokit(comments.slice(1));
    const decision = await client(stub).latestDecision(13);
    expect(decision).toBe("go");
    // 3 full pages plus the empty existence probe.
    expect(stub.calls).toHaveLength(4);
  });

  it("narrows polling with since so repeat polls stay cheap", async () => {
    const stub = new StubOctokit([
      comment(OWNER, "## Owner decision required", "2026-01-01T00:00:00.000Z"),
      comment(OWNER, "/decision later", "2026-01-01T01:00:00.000Z")
    ]);
    const api = client(stub);
    expect(await api.latestDecision(13, "2026-01-01T02:00:00.000Z")).toBeNull();
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.params["since"]).toBe("2026-01-01T01:59:59.000Z");
  });

  it("returns a branch-prefixed PR with early exit instead of scanning everything", async () => {
    const pulls = [pull(201, "issue/13-fix"), ...Array.from({ length: 250 }, (_, index) => pull(300 + index, `other-${index}`))];
    const stub = new StubOctokit([], pulls);
    const found = await client(stub).findOpenPullRequestForIssue(13);
    expect(found).toEqual({ number: 201, url: "https://example.test/pulls/201" });
    expect(stub.calls).toHaveLength(1);
  });

  it("matches body references only for the exact issue number", async () => {
    const stub = new StubOctokit([], [
      pull(202, "unrelated", "Fixes #130"),
      pull(203, "issue/130-other", null),
      pull(204, "another-branch", "Closes #13 and updates docs")
    ]);
    const found = await client(stub).findOpenPullRequestForIssue(13);
    expect(found?.number).toBe(204);
    // Match sits on the single short page: no further requests.
    expect(stub.calls).toHaveLength(1);
  });

  it("blocks instead of risking a duplicate when open PRs overflow the window", async () => {
    const pulls = Array.from({ length: 350 }, (_, index) => pull(400 + index, `other-${index}`));
    const stub = new StubOctokit([], pulls);
    await expect(client(stub).findOpenPullRequestForIssue(13)).rejects.toBeInstanceOf(GitHubTruncatedError);
    expect(stub.calls).toHaveLength(4);
  });

  it("keeps pure matching semantics for branch and body predicates", () => {
    expect(matchOpenPullRequestForIssue([pull(1, "issue/13-x")], 13)).toEqual({
      number: 1,
      url: "https://example.test/pulls/1"
    });
    expect(matchOpenPullRequestForIssue([pull(1, "issue/130-x")], 13)).toBeNull();
    expect(matchOpenPullRequestForIssue([pull(1, "x", "Resolves #13")], 13)?.number).toBe(1);
    expect(matchOpenPullRequestForIssue([pull(1, "x", "Resolves #131")], 13)).toBeNull();
    expect(selectDecisionComment([comment("intruder", "/decision x", "2026-01-01T00:00:00.000Z")], OWNER)).toBeNull();
  });
});

describe("bounded GitHub retries", () => {
  it("retries transient failures and succeeds within budget", async () => {
    const stub = new StubOctokit([comment(OWNER, "/decision yes", "2026-01-01T00:00:00.000Z")]);
    stub.fail("listComments", [requestError(502, "Bad gateway"), requestError(502, "Bad gateway")]);
    const decision = await client(stub, { maxRetries: 3 }).latestDecision(13);
    expect(decision).toBe("yes");
    expect(stub.calls).toHaveLength(3);
  });

  it("stops after the retry budget and keeps the failure visible", async () => {
    const stub = new StubOctokit([]);
    stub.fail("pulls.list", [
      ...Array.from({ length: 4 }, () => Object.assign(requestError(429, "API rate limit exceeded"), { response: { headers: { "retry-after": "0" } } }))
    ]);
    const error = await client(stub, { maxRetries: 2 }).findOpenPullRequestForIssue(13).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("failed after 3 attempt(s)");
    expect((error as Error).message).toContain("rate-limited");
    expect(stub.calls).toHaveLength(3);
  });

  it("does not retry authentication failures", async () => {
    const stub = new StubOctokit([]);
    stub.fail("pulls.list", [requestError(401, "Bad credentials")]);
    await expect(client(stub, { maxRetries: 3 }).findOpenPullRequestForIssue(13)).rejects.toThrow("failed after 1 attempt(s): authentication/permission failure");
    expect(stub.calls).toHaveLength(1);
  });
});

describe("GitHub review regressions", () => {
  it("rejects edited historical approvals independently of the update-filtered request subset", async () => {
    const comments = [
      { ...comment(OWNER, "## Owner decision required", "2026-01-01T00:00:00Z"), id: 1, updated_at: "2026-01-01T00:10:00Z" },
      { ...comment(OWNER, "/decision obsolete", "2026-01-01T00:01:00Z"), id: 2, updated_at: "2026-01-01T00:10:00Z" },
      { ...comment(OWNER, "## Owner decision required", "2026-01-01T00:05:00Z"), id: 3 }
    ];
    const api = client(new StubOctokit(comments));
    expect(await api.latestDecision(13, "2026-01-01T00:05:00Z", 3)).toBeNull();
    expect(await api.latestDecision(13, "2026-01-01T00:09:00Z")).toBeNull();
    comments.push({ ...comment(OWNER, "/decision current", "2026-01-01T00:06:00Z"), id: 4 });
    expect(await api.latestDecision(13, "2026-01-01T00:05:00Z", 3)).toBe("current");
  });

  it("retains request authentication, ordering and strict timestamp boundaries across pages", async () => {
    const comments = [
      { ...comment(OWNER, "## Owner decision required", "2026-01-01T00:05:00Z"), id: 3 },
      { ...comment(OWNER, "/decision same second", "2026-01-01T00:05:00Z"), id: 4 },
      { ...comment("intruder", "## Owner decision required", "2026-01-01T00:06:00Z"), id: 5 },
      { ...comment(OWNER, "/decision valid", "2026-01-01T00:06:00Z"), id: 6 },
      { ...comment("intruder", "/decision attack", "2026-01-01T00:07:00Z"), id: 7 }
    ];
    const stub = new StubOctokit(comments);
    expect(await client(stub, { perPage: 2 }).latestDecision(13, "2026-01-01T00:05:00Z", 3)).toBe("valid");
    expect(stub.calls).toHaveLength(3);
  });

  it("never accepts a same-second decision reply; only a new later reply counts", async () => {
    // Strict `>` boundary against the fixed request timestamp: a reply
    // stamped in the request's own second is never an answer. Re-polling the
    // unchanged window still returns null; the owner must post a new reply
    // with a strictly later creation timestamp.
    const comments = [
      { ...comment(OWNER, "## Owner decision required", "2026-01-01T00:05:00Z"), id: 3 },
      { ...comment(OWNER, "/decision same second", "2026-01-01T00:05:00Z"), id: 4 }
    ];
    expect(selectDecisionComment(comments, OWNER, "2026-01-01T00:05:00Z", 3)).toBeNull();
    const api = client(new StubOctokit(comments));
    expect(await api.latestDecision(13, "2026-01-01T00:05:00Z", 3)).toBeNull();
    // Waiting and polling again changes nothing while the window is unchanged.
    expect(await api.latestDecision(13, "2026-01-01T00:05:00Z", 3)).toBeNull();
    comments.push({ ...comment(OWNER, "/decision later", "2026-01-01T00:05:01Z"), id: 5 });
    expect(await client(new StubOctokit(comments)).latestDecision(13, "2026-01-01T00:05:00Z", 3)).toBe("later");
  });

  it("fetches only the relevant window out of 10,000 historical comments", async () => {
    const comments = [...fillerComments(10_000),
      comment(OWNER, "## Owner decision required", "2026-02-01T00:00:00Z"),
      comment(OWNER, "/decision go", "2026-02-01T00:01:00Z")];
    const stub = new StubOctokit(comments);
    expect(await client(stub).latestDecision(13, "2026-02-01T00:00:00Z")).toBe("go");
    expect(stub.calls).toHaveLength(1); // old full pagination: 101 requests
  });

  it.each([299, 300, 301, 10_000])("bounds no-match PR lookup with %i PRs", async (count) => {
    const stub = new StubOctokit([], Array.from({ length: count }, (_, i) => pull(i + 1, `other-${i}`)));
    const lookup = client(stub).findOpenPullRequestForIssue(13, { head: "issue/13-fix", base: "main" });
    if (count > 300) await expect(lookup).rejects.toBeInstanceOf(GitHubTruncatedError);
    else expect(await lookup).toBeNull();
    expect(stub.calls).toHaveLength(count < 300 ? 3 : 4);
  });

  it.each(["fork", "base", "branch", "repository"])("refuses publication reuse on a misleading %s", async (kind) => {
    const candidate = pull(1, "issue/13-fix", "Fixes #13");
    if (kind === "fork") candidate.head.repo.full_name = "attacker/fork";
    if (kind === "base") candidate.base!.ref = "other";
    if (kind === "branch") candidate.head.ref = "unrelated";
    if (kind === "repository") candidate.base!.repo.full_name = "owner/other";
    const api = client(new StubOctokit([], [candidate]));
    expect(await api.findOpenPullRequestForIssue(13)).toEqual({ number: 1, url: candidate.html_url });
    await expect(api.findOpenPullRequestForIssue(13, { head: "issue/13-fix", base: "main" })).rejects.toThrow("conflicts");
  });

  it("finds the exact target on a later page despite an earlier misleading reference", async () => {
    const misleading = pull(1, "unrelated-branch", "Fixes #13");
    const exact = pull(2, "issue/13-fix");
    const stub = new StubOctokit([], [misleading, exact]);
    const found = await client(stub, { perPage: 1, maxPages: 3 }).findOpenPullRequestForIssue(13, { head: "issue/13-fix", base: "main" });
    expect(found).toEqual({ number: 2, url: "https://example.test/pulls/2" });
    // Scanned past the misleading first page, still bounded.
    expect(stub.calls).toHaveLength(2);
  });

  it("still blocks on a misleading-only reference after scanning the window", async () => {
    const misleading = pull(1, "unrelated-branch", "Fixes #13");
    const stub = new StubOctokit([], [misleading]);
    await expect(
      client(stub, { perPage: 1, maxPages: 3 }).findOpenPullRequestForIssue(13, { head: "issue/13-fix", base: "main" })
    ).rejects.toThrow("conflicts");
    // Full bounded window examined: short page terminates, no reuse.
    expect(stub.calls).toHaveLength(2);
  });

  it("fails closed with a sanitized error on a pull entry with missing base", async () => {
    const malformed = pull(1, "issue/13-fix") as PullStub & { base?: unknown };
    delete malformed.base;
    const api = client(new StubOctokit([], [malformed as PullStub]));
    const error = await api.findOpenPullRequestForIssue(13, { head: "issue/13-fix", base: "main" }).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(GitHubRequestError);
    expect(error).not.toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain("missing base");
    expect((error as Error).message).not.toContain("secret");
  });

  it("reconciles only the exact publication target", async () => {
    const api = client(new StubOctokit([], [pull(1, "issue/13-fix")]));
    expect(await api.findOpenPullRequestForIssue(13, { head: "issue/13-fix", base: "main" })).toEqual({ number: 1, url: "https://example.test/pulls/1" });
  });

  it("reconciles a remotely accepted PR after its creation response was lost", async () => {
    const pulls: PullStub[] = [];
    const stub = new StubOctokit([], pulls);
    stub.pulls.create = async () => {
      stub.calls.push({ method: "create", params: {} });
      pulls.push(pull(99, "issue/13-fix"));
      throw requestError(502, "response lost");
    };
    const api = client(stub);
    await expect(api.createPullRequest({ title: "fix", head: "issue/13-fix", base: "main", body: "Fixes #13" })).rejects.toThrow("ambiguous");
    expect(await api.findOpenPullRequestForIssue(13, { head: "issue/13-fix", base: "main" })).toEqual({ number: 99, url: "https://example.test/pulls/99" });
    expect(stub.calls.map((call) => call.method)).toEqual(["create", "pulls.list"]);
  });

  it("honors primary rate-limit reset headers and rejects invalid client bounds", async () => {
    const stub = new StubOctokit();
    stub.fail("get", [Object.assign(requestError(403, "Forbidden"), { response: { headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 15) } } })]);
    const waits: number[] = [];
    const api = new GitHubClient("owner/repo", "test-token", { baseDelayMs: 0 }, { octokit: stub as unknown as Octokit, sleep: async (ms) => { waits.push(ms); } });
    await api.getIssue(13);
    expect(waits[0]).toBeGreaterThan(14_000);
    expect(waits[0]).toBeLessThanOrEqual(16_000);
    expect(stub.calls).toHaveLength(2);
    for (const limits of [{ maxRetries: Infinity }, { maxPages: 0 }, { perPage: 0 }, { perPage: 101 }, { baseDelayMs: -1 }]) {
      expect(() => client(stub, limits)).toThrow("Invalid GitHub limit");
    }
    // Aligned lower bound: perPage 1 is accepted by the client.
    expect(() => client(stub, { perPage: 1 })).not.toThrow();
  });

  it.each(["createComment", "update", "create"])("does not replay an ambiguous %s write", async (method) => {
    const stub = new StubOctokit();
    stub.fail(method, [requestError(502, "response lost after server accepted the write")]);
    const api = client(stub);
    const action = method === "createComment" ? api.comment(13, "request") : method === "update" ? api.updateIssue(13, { body: "proposal" }) : api.createPullRequest({ title: "fix", head: "issue/13-fix", base: "main", body: "Fixes #13" });
    await expect(action).rejects.toThrow("Write outcome may be ambiguous");
    expect(stub.calls).toHaveLength(1);
  });

  it("honors server cooldowns and stops instead of sleeping beyond its budget", async () => {
    for (const seconds of [10, 120]) {
      const stub = new StubOctokit();
      stub.fail("get", [Object.assign(requestError(429, "rate limit"), { response: { headers: { "retry-after": String(seconds) } } })]);
      const waits: number[] = [];
      const api = new GitHubClient("owner/repo", "test-token", { baseDelayMs: 0 }, { octokit: stub as unknown as Octokit, sleep: async (ms) => { waits.push(ms); } });
      if (seconds === 10) { await api.getIssue(13); expect(waits).toEqual([10_000]); }
      else { await expect(api.getIssue(13)).rejects.toThrow("rate-limited"); expect(waits).toEqual([]); }
    }
  });

  it("cancels before any subsequent request during read backoff", async () => {
    const scope = new ExecutionScope();
    const stub = new StubOctokit();
    stub.fail("get", [requestError(502, "temporary")]);
    const api = new GitHubClient("owner/repo", "test-token", {}, { octokit: stub as unknown as Octokit, sleep: async () => { scope.cancel(); } });
    await expect(withinExecution(scope, () => api.getIssue(13))).rejects.toThrow("Workflow interrupted");
    expect(stub.calls).toHaveLength(1);
  });

  it("does not expose raw response secrets in diagnostics", async () => {
    const stub = new StubOctokit();
    stub.fail("get", [requestError(401, "secret-token-body")]);
    await expect(client(stub).getIssue(13)).rejects.not.toThrow("secret-token-body");
  });
});

describe("githubLimits configuration", () => {
  it("defaults to the bounded 3x100 window with retries", async () => {
    const root = await mkdtemp(join(tmpdir(), "orchestrator-github-limits-"));
    const path = join(root, "workflow.yml");
    await writeFile(
      path,
      ["repository: owner/repo", "repositoryPath: /tmp/repo"].join("\n"),
      "utf8"
    );
    const config = await loadConfig(path);
    expect(config.githubLimits).toEqual({ perPage: 100, maxPages: 3, maxRetries: 3, baseDelayMs: 1000 });
  });

  it("accepts explicit bounds and rejects out-of-range values", async () => {
    const root = await mkdtemp(join(tmpdir(), "orchestrator-github-limits-"));
    const path = join(root, "workflow.yml");
    await writeFile(
      path,
      ["repository: owner/repo", "repositoryPath: /tmp/repo", "githubLimits:", "  perPage: 50", "  maxPages: 2", "  maxRetries: 1", "  baseDelayMs: 0"].join("\n"),
      "utf8"
    );
    const config = await loadConfig(path);
    expect(config.githubLimits).toEqual({ perPage: 50, maxPages: 2, maxRetries: 1, baseDelayMs: 0 });

    const invalid = join(root, "invalid.yml");
    await writeFile(
      invalid,
      ["repository: owner/repo", "repositoryPath: /tmp/repo", "githubLimits:", "  maxPages: 99"].join("\n"),
      "utf8"
    );
    await expect(loadConfig(invalid)).rejects.toThrow();

    const aligned = join(root, "aligned.yml");
    await writeFile(
      aligned,
      ["repository: owner/repo", "repositoryPath: /tmp/repo", "githubLimits:", "  perPage: 1"].join("\n"),
      "utf8"
    );
    expect((await loadConfig(aligned)).githubLimits?.perPage).toBe(1);

    for (const perPage of [0, 101]) {
      const bad = join(root, `bad-perpage-${perPage}.yml`);
      await writeFile(
        bad,
        ["repository: owner/repo", "repositoryPath: /tmp/repo", "githubLimits:", `  perPage: ${perPage}`].join("\n"),
        "utf8"
      );
      await expect(loadConfig(bad)).rejects.toThrow();
    }
  });
});

describe("authoritative owner-decision account (issue #30)", () => {
  it("defaults to the repository owner for user-owned repositories", async () => {
    const stub = new StubOctokit([
      comment(OWNER, "## Owner decision required", "2026-01-01T00:01:00.000Z"),
      comment(OWNER, "/decision approve", "2026-01-01T00:02:00.000Z")
    ]);
    const api = client(stub);
    expect(api.decisionOwner).toBe(OWNER);
    expect(await api.latestDecision(13)).toBe("approve");
    expect(await api.getRepositoryOwnerType()).toBe("User");
  });

  it("accepts only the configured decider on organisation-owned repositories", async () => {
    const comments = [
      comment("some-org", "## Owner decision required", "2026-01-01T00:01:00.000Z"),
      comment("some-org", "/decision org says go", "2026-01-01T00:02:00.000Z"),
      comment("human-decider", "/decision human says go", "2026-01-01T00:03:00.000Z"),
      comment("intruder", "/decision hacked", "2026-01-01T00:04:00.000Z")
    ];
    expect(selectDecisionComment(comments, "human-decider")).toBe("human says go");
    expect(selectDecisionComment(comments, "some-org")).toBe("org says go");
    const stub = new StubOctokit(comments, [], "Organization");
    const api = client(stub, undefined, "human-decider");
    expect(api.decisionOwner).toBe("human-decider");
    expect(await api.latestDecision(13)).toBe("human says go");
    expect(await api.getRepositoryOwnerType()).toBe("Organization");
  });

  it("rejects an invalid configured decider instead of deadlocking later", () => {
    const stub = new StubOctokit();
    expect(() => client(stub, undefined, "-not-a-login-")).toThrow("Invalid owner-decision account");
    expect(() => client(stub, undefined, "")).not.toThrow();
  });

  it("maps unknown owner types to Other and surfaces lookup failures", async () => {
    expect(await client(new StubOctokit([], [], "Bot")).getRepositoryOwnerType()).toBe("Other");
    const stub = new StubOctokit();
    stub.fail("repos.get", [requestError(502, "Bad gateway"), requestError(502, "Bad gateway"), requestError(502, "Bad gateway"), requestError(502, "Bad gateway")]);
    await expect(client(stub).getRepositoryOwnerType()).rejects.toThrow("failed after");
  });

  it("parses an explicit decisionOwner and rejects invalid logins", async () => {
    const root = await mkdtemp(join(tmpdir(), "orchestrator-decision-owner-"));
    const path = join(root, "workflow.yml");
    await writeFile(path, ["repository: some-org/repo", "repositoryPath: /tmp/repo", "decisionOwner: human-decider"].join("\n"), "utf8");
    expect((await loadConfig(path)).decisionOwner).toBe("human-decider");
    const invalid = join(root, "invalid.yml");
    await writeFile(invalid, ["repository: owner/repo", "repositoryPath: /tmp/repo", "decisionOwner: '-bad-'"].join("\n"), "utf8");
    await expect(loadConfig(invalid)).rejects.toThrow();
  });
});
