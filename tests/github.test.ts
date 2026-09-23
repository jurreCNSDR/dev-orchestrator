import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Octokit } from "@octokit/rest";
import {
  DEFAULT_GITHUB_LIMITS,
  GitHubClient,
  GitHubTruncatedError,
  matchOpenPullRequestForIssue,
  selectDecisionComment
} from "../src/github.js";
import { loadConfig } from "../src/config.js";

const OWNER = "owner";

interface CommentStub {
  user: { login: string } | null;
  body: string;
  created_at: string;
}

interface PullStub {
  number: number;
  html_url: string;
  head: { ref: string };
  body: string | null;
}

function comment(login: string, body: string, createdAt: string): CommentStub {
  return { user: { login }, body, created_at: createdAt };
}

function pull(number: number, head: string, body: string | null = null): PullStub {
  return { number, html_url: `https://example.test/pulls/${number}`, head: { ref: head }, body };
}

/** Minimal Octokit stub that emulates server-side pagination and `since`. */
class StubOctokit {
  readonly calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  /** Countdown failures per method: each call consumes one entry while available. */
  readonly failures = new Map<string, unknown[]>();

  constructor(
    private readonly commentItems: CommentStub[] = [],
    private readonly pullItems: PullStub[] = []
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
    get: async (): Promise<never> => {
      throw new Error("not stubbed");
    },
    createComment: async (): Promise<{ data: Record<string, never> }> => {
      return { data: {} };
    },
    update: async (): Promise<{ data: Record<string, never> }> => {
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
      const visible = this.commentItems.filter((item) => new Date(item.created_at).getTime() >= since);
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
      throw new Error("not stubbed");
    }
  };
}

function requestError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function client(stub: StubOctokit, limits?: { perPage?: number; maxPages?: number; maxRetries?: number; baseDelayMs?: number }): GitHubClient {
  return new GitHubClient(`${OWNER}/repo`, "test-token", { baseDelayMs: 0, ...limits }, {
    octokit: stub as unknown as Octokit,
    sleep: async () => undefined
  });
}

function fillerComments(count: number, startMinutes = 0): CommentStub[] {
  return Array.from({ length: count }, (_, index) =>
    comment(OWNER, `filler ${index}`, new Date(Date.UTC(2026, 0, 1, 0, startMinutes + index)).toISOString())
  );
}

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
    expect(stub.calls[0]?.params["since"]).toBe("2025-12-31T00:00:00.000Z");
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
    expect(stub.calls[0]?.params["since"]).toBe("2026-01-01T02:00:00.000Z");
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
      requestError(429, "API rate limit exceeded"),
      requestError(429, "API rate limit exceeded"),
      requestError(429, "API rate limit exceeded"),
      requestError(429, "API rate limit exceeded")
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
    await expect(client(stub, { maxRetries: 3 }).findOpenPullRequestForIssue(13)).rejects.toThrow("Bad credentials");
    expect(stub.calls).toHaveLength(1);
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
  });
});
