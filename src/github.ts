import { Octokit } from "@octokit/rest";
import { assertRunning, currentExecution, interruptibleSleep, RunCancelledError } from "./execution-scope.js";

export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  state: string;
}

export interface GitHubPort {
  getIssue(issueNumber: number): Promise<GitHubIssue>;
  updateIssue?(issueNumber: number, input: { body: string }): Promise<void>;
  comment(issueNumber: number, body: string): Promise<CommentReference | void>;
  latestDecision(issueNumber: number, sinceIso?: string, requestId?: number): Promise<string | null>;
  /** Single-window answer plus near-miss diagnosis (issue #31). */
  inspectDecision(issueNumber: number, sinceIso?: string, requestId?: number): Promise<DecisionInspection>;
  /** Repository owner account type for the configured target (issue #30). */
  getRepositoryOwnerType(): Promise<RepositoryOwnerType>;
  findOpenPullRequestForIssue(issueNumber: number, expected?: PullRequestTarget): Promise<{ number: number; url: string } | null>;
  createPullRequest(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<{ number: number; url: string }>;
}

export interface CommentReference { id: number; createdAt: string }
export interface PullRequestTarget { head: string; base: string }

/** Account type of the configured repository owner (issue #30). */
export type RepositoryOwnerType = "User" | "Organization" | "Other";

/** Safe, bounded diagnostic: never persist Octokit's raw response/body/headers. */
export class GitHubRequestError extends Error {}

export interface GitHubLimits {
  perPage: number;
  maxPages: number;
  maxRetries: number;
  baseDelayMs: number;
}

export const DEFAULT_GITHUB_LIMITS: GitHubLimits = {
  perPage: 100,
  maxPages: 3,
  maxRetries: 3,
  baseDelayMs: 1000
};

/**
 * Thrown when a lookup hits the configured page cap with a full trailing
 * page, meaning unexamined items may exist. Callers must treat this as a
 * blocker (fail safe) rather than answering from a partial window: a missing
 * decision-request anchor or a PR beyond the cap would otherwise cause stale
 * decisions or duplicate PRs.
 */
export class GitHubTruncatedError extends Error {
  constructor(operation: string, examined: number, readonly limits: GitHubLimits) {
    super(
      `GitHub API ${operation} exceeded the bounded lookup ` +
      `(${limits.maxPages} pages x ${limits.perPage} items, ${examined} examined). ` +
      `Refusing to answer from a partial window; retry with a narrower window or raise githubLimits.maxPages.`
    );
    this.name = "GitHubTruncatedError";
  }
}

interface IssueCommentShape {
  id?: number;
  user?: { login?: string } | null;
  body?: string | null;
  created_at?: string;
}

interface PullShape {
  number: number;
  html_url: string;
  head: { ref: string; repo?: { full_name: string } | null };
  base?: { ref: string; repo?: { full_name: string } | null };
  body?: string | null;
}

/**
 * Pure owner-decision selection over an already-fetched comment window.
 * Kept separate from pagination so the filtering semantics stay unit-testable:
 * only the authoritative decider account counts, replies anchor to the latest
 * decider-authored decision request, and only `/decision ` replies after that
 * anchor qualify (last one wins).
 */
export type DecisionNearMissReason = "unrecognized-prefix" | "wrong-account" | "not-strictly-later";

export interface DecisionNearMiss {
  id?: number;
  author: string;
  createdAt: string;
  reason: DecisionNearMissReason;
}

export interface DecisionInspection {
  answer: string | null;
  nearMiss: DecisionNearMiss | null;
}

function decisionWindow(
  comments: IssueCommentShape[],
  decider: string,
  sinceIso?: string,
  requestId?: number
): { scoped: IssueCommentShape[]; threshold: number } {
  // `since` filters UPDATED timestamps at GitHub. Edited historical comments
  // must never replace the durable request boundary or replay an old answer.
  const scoped = requestId !== undefined
    ? comments.filter((comment) => comment.id !== undefined && comment.id >= requestId)
    : [...comments];
  // Anchor replies to the latest decider-authored decision request. This is more
  // robust than relying only on local state timestamps: a process may refresh
  // local metadata after the owner already replied from their phone.
  const latestRequest = scoped
    .filter((comment) => comment.user?.login === decider)
    .filter((comment) => (comment.body ?? "").trim().toLowerCase().startsWith("## owner decision required"))
    .at(-1);
  const threshold = Math.max(Date.parse(latestRequest?.created_at ?? "") || 0, Date.parse(sinceIso ?? "") || 0);
  return { scoped, threshold };
}

/**
 * A `/decision`-like body is the trimmed, case-insensitive prefix `/decision`
 * followed by end-of-body or a separator (space, colon, newline, tab, CR).
 * Bare chatter never counts: only decision-like bodies can become a near-miss,
 * so routine comments after the anchor stay silent. `/decisionary` is not
 * decision-like.
 */
function isDecisionLikeBody(loweredTrimmedBody: string): boolean {
  if (loweredTrimmedBody === "/decision") return true;
  if (loweredTrimmedBody.startsWith("/decision ")) return true;
  return ["/decision:", "/decision\n", "/decision\r", "/decision\t"].some((prefix) => loweredTrimmedBody.startsWith(prefix));
}

/**
 * Pure near-miss diagnosis over an already-fetched comment window (issue #31).
 * Uses the same request anchor and timestamp boundary as `selectDecisionComment`
 * so acceptance semantics are unchanged: anything reported here is rejected
 * today for exactly the reported reason. Returns one entry per rejected
 * decision-like reply in comment order; callers report the most recent.
 * No comment body content is returned, only metadata needed to identify
 * the reply. Priority when several reasons apply: `not-strictly-later`
 * first, then `wrong-account`, then `unrecognized-prefix`.
 */
export function describeDecisionNearMisses(
  comments: IssueCommentShape[],
  decider: string,
  sinceIso?: string,
  requestId?: number
): DecisionNearMiss[] {
  const { scoped, threshold } = decisionWindow(comments, decider, sinceIso, requestId);
  const misses: DecisionNearMiss[] = [];
  for (const comment of scoped) {
    const trimmed = (comment.body ?? "").trim();
    const lowered = trimmed.toLowerCase();
    if (!isDecisionLikeBody(lowered)) continue;
    const login = comment.user?.login;
    const createdAt = comment.created_at ?? "";
    const timestampOk = !threshold || Date.parse(createdAt) > threshold;
    const accountOk = login === decider;
    const prefixOk = lowered.startsWith("/decision ");
    const answerOk = prefixOk && trimmed.slice("/decision ".length).trim().length > 0;
    if (timestampOk && accountOk && prefixOk && answerOk) continue;
    const reason: DecisionNearMissReason = !timestampOk
      ? "not-strictly-later"
      : !accountOk
        ? "wrong-account"
        : "unrecognized-prefix";
    misses.push({
      ...(comment.id !== undefined ? { id: comment.id } : {}),
      author: diagnosticMetadata(login ?? "unknown", 100),
      createdAt: diagnosticMetadata(createdAt, 40),
      reason
    });
  }
  return misses;
}

/**
 * Single-line local operator diagnostic for a near-miss reply (issue #31).
 * Contains only metadata (reason, author, id, timestamp): never comment body
 * content. Acceptance semantics are unchanged; this only explains why the
 * observed reply did not count.
 */
function diagnosticMetadata(value: string, limit: number): string {
  return value.replace(/[^a-zA-Z0-9_.:@+-]/g, "?").slice(0, limit);
}

export function formatDecisionNearMiss(nearMiss: DecisionNearMiss, decider: string): string {
  const identity = [
    `reason: ${nearMiss.reason}`,
    `author: @${diagnosticMetadata(nearMiss.author, 100)}`,
    ...(nearMiss.id !== undefined ? [`id: ${nearMiss.id}`] : []),
    ...(nearMiss.createdAt ? [`at: ${diagnosticMetadata(nearMiss.createdAt, 40)}`] : [])
  ].join(", ");
  return `Seen a decision-like reply that was not accepted (${identity}). Expected: a comment from @${decider} starting with \`/decision <answer>\` (literal space, nonempty answer), created strictly after the request. Editing can fix syntax; an old or same-second creation timestamp requires a new reply.`;
}

export function selectDecisionComment(
  comments: IssueCommentShape[],
  decider: string,
  sinceIso?: string,
  requestId?: number
): string | null {
  const { scoped, threshold } = decisionWindow(comments, decider, sinceIso, requestId);

  // Strict `>` is deliberate: a reply whose creation timestamp is not
  // strictly later than the request anchor is never accepted for that
  // request, no matter how often the window is re-polled. Selection compares
  // immutable creation time, so editing the reply does not help either; the
  // owner must post a new reply with a strictly later creation timestamp.
  const candidates = scoped
    .filter((comment) => comment.user?.login === decider)
    .filter((comment) => !threshold || Date.parse(comment.created_at ?? "") > threshold)
    .map((comment) => (comment.body ?? "").trim())
    .filter((body) => body.toLowerCase().startsWith("/decision "));

  if (!candidates.length) return null;
  return candidates.at(-1)!.slice("/decision ".length).trim() || null;
}

/**
 * Broad preflight conflict detection. Publication additionally requires the
 * exact repository/head/base; an issue reference alone cannot authorize reuse.
 */
export function matchOpenPullRequestForIssue(
  pulls: PullShape[],
  issueNumber: number
): { number: number; url: string } | null {
  const issuePattern = new RegExp(`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s+#${issueNumber}\\b`, "i");
  const branchPrefix = `issue/${issueNumber}-`;
  const match = pulls.find((pull) => pull.head.ref.startsWith(branchPrefix) || issuePattern.test(pull.body ?? ""));
  return match ? { number: match.number, url: match.html_url } : null;
}

export class GitHubClient implements GitHubPort {
  private readonly octokit: Octokit;
  private readonly owner: string;
  private readonly repo: string;
  /** Authoritative owner-decision login (issue #30): explicit config or repo owner. */
  readonly decisionOwner: string;
  private readonly limits: GitHubLimits;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    repository: string,
    token = process.env.GITHUB_TOKEN,
    limits?: Partial<GitHubLimits>,
    dependencies?: { octokit?: Octokit; sleep?: (ms: number) => Promise<void>; decisionOwner?: string }
  ) {
    if (!token) throw new Error("GITHUB_TOKEN is required.");
    const [owner, repo] = repository.split("/");
    if (!owner || !repo) throw new Error(`Invalid repository: ${repository}`);
    this.owner = owner;
    this.repo = repo;
    const decider = dependencies?.decisionOwner?.trim() || owner;
    if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(decider)) {
      throw new Error(`Invalid owner-decision account: ${decider}. Set decisionOwner to a valid GitHub login.`);
    }
    this.decisionOwner = decider;
    this.octokit = dependencies?.octokit ?? new Octokit({ auth: token });
    this.limits = { ...DEFAULT_GITHUB_LIMITS, ...limits };
    for (const [key, min, max] of [["perPage", 1, 100], ["maxPages", 1, 10], ["maxRetries", 0, 5], ["baseDelayMs", 0, 30_000]] as const) {
      const value = this.limits[key];
      if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid GitHub limit ${key}; expected ${min}..${max}.`);
    }
    this.sleep = dependencies?.sleep ?? interruptibleSleep;
  }

  async getIssue(issueNumber: number): Promise<GitHubIssue> {
    const { data } = await this.withRetry(`getIssue #${issueNumber}`, () =>
      this.octokit.issues.get({
        owner: this.owner,
        repo: this.repo,
        issue_number: issueNumber,
        request: this.requestOptions()
      })
    );
    if ("pull_request" in data) throw new Error(`#${issueNumber} is a pull request, not an issue.`);
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? "",
      state: data.state
    };
  }

  async comment(issueNumber: number, body: string): Promise<CommentReference> {
    const { data } = await this.withRetry(`comment #${issueNumber}`, () =>
      this.octokit.issues.createComment({
        owner: this.owner,
        repo: this.repo,
        issue_number: issueNumber,
        body,
        request: this.requestOptions()
      }), false
    );
    return { id: data.id, createdAt: data.created_at };
  }

  async updateIssue(issueNumber: number, input: { body: string }): Promise<void> {
    await this.withRetry(`updateIssue #${issueNumber}`, () =>
      this.octokit.issues.update({
        owner: this.owner,
        repo: this.repo,
        issue_number: issueNumber,
        body: input.body,
        request: this.requestOptions()
      }), false
    );
  }

  async latestDecision(issueNumber: number, sinceIso?: string, requestId?: number): Promise<string | null> {
    return (await this.inspectDecision(issueNumber, sinceIso, requestId)).answer;
  }

  /**
   * Single-window decision inspection (issue #31): one bounded fetch feeds
   * both acceptance (`selectDecisionComment`) and near-miss diagnosis
   * (`describeDecisionNearMisses`), so polling logs a diagnosis without a
   * second GitHub read. Pagination, probe, retry and truncation semantics
   * are identical to the former `latestDecision` path.
   */
  async inspectDecision(issueNumber: number, sinceIso?: string, requestId?: number): Promise<DecisionInspection> {
    const comments = await this.fetchDecisionComments(issueNumber, sinceIso);
    return {
      answer: selectDecisionComment(comments, this.decisionOwner, sinceIso, requestId),
      nearMiss: describeDecisionNearMisses(comments, this.decisionOwner, sinceIso, requestId).at(-1) ?? null
    };
  }

  private async fetchDecisionComments(issueNumber: number, sinceIso?: string): Promise<IssueCommentShape[]> {
    const comments: IssueCommentShape[] = [];
    // The examined window is capped at maxPages x perPage. A full trailing
    // page is followed by one existence probe: an empty probe proves nothing
    // was missed (exact multiples of perPage must not block), while any probe
    // item means unexamined comments may exist and we throw instead of
    // guessing from a partial window.
    for (let page = 1; ; page += 1) {
      const { data } = await this.withRetry(`latestDecision #${issueNumber} page ${page}`, () =>
        this.octokit.issues.listComments({
          owner: this.owner,
          repo: this.repo,
          issue_number: issueNumber,
          per_page: this.limits.perPage,
          page,
          // Include the request's second regardless of the API's boundary
          // precision. Selection still uses the exact durable boundary.
          ...(sinceIso ? { since: new Date(Date.parse(sinceIso) - 1000).toISOString() } : {}),
          request: this.requestOptions()
        })
      );
      if (page > this.limits.maxPages) {
        // Existence probe: any item proves unexamined comments exist beyond
        // the window, so the anchor or a newer decision could be missed.
        if (data.length > 0) {
          throw new GitHubTruncatedError(`latestDecision #${issueNumber}`, comments.length, this.limits);
        }
        return comments;
      }
      comments.push(...data);
      if (data.length < this.limits.perPage) {
        return comments;
      }
    }
  }

  /**
   * Account type of the configured repository owner (issue #30). Used by
   * preflight to fail closed when an organisation-owned target has no
   * explicit `decisionOwner`: the organisation name can never match a human
   * `/decision` reply, so the run would deadlock at its first owner gate.
   */
  async getRepositoryOwnerType(): Promise<RepositoryOwnerType> {
    const { data } = await this.withRetry("getRepositoryOwnerType", () =>
      this.octokit.repos.get({
        owner: this.owner,
        repo: this.repo,
        request: this.requestOptions()
      })
    );
    const type = (data as { owner?: { type?: unknown } } | null)?.owner?.type;
    if (type === "Organization") return "Organization";
    if (type === "User") return "User";
    return "Other";
  }

  async findOpenPullRequestForIssue(issueNumber: number, expected?: PullRequestTarget): Promise<{ number: number; url: string } | null> {
    // Deliberately list-based (not search): the search index is eventually
    // consistent and could miss a just-created PR, causing duplicates. Pages
    // are checked incrementally so an early match avoids further requests,
    // and a final existence probe distinguishes an exact page-multiple (safe)
    // from a genuinely overflowing collection (block). Callers must not cache
    // a null across stages: finalization re-checks because publication
    // evidence must reflect current state, not preflight.
    // Publication reconciliation scans the full bounded window for the exact
    // head repository/ref plus base repository/ref before reporting a
    // misleading-reference conflict: an early misleading entry must not hide
    // the exact target on a later page. A misleading reference still never
    // authorizes reuse; it blocks once the window proves no exact match.
    let conflict: { number: number } | null = null;
    const conflictError = (pullNumber: number) =>
      new GitHubRequestError(`GitHub PR #${pullNumber} conflicts with issue #${issueNumber}; it does not match this run's repository/head/base. Inspect before publication.`);
    for (let page = 1; ; page += 1) {
      const { data } = await this.withRetry(`findOpenPullRequest #${issueNumber} page ${page}`, () =>
        this.octokit.pulls.list({
          owner: this.owner,
          repo: this.repo,
          state: "open",
          per_page: this.limits.perPage,
          page,
          request: this.requestOptions()
        })
      );
      // The cap guards the no-match answer against missed PRs. A known
      // preflight conflict or an exact publication target can exit early.
      if (!expected) {
        const match = matchOpenPullRequestForIssue(data, issueNumber);
        if (match) return match;
      } else {
        // Broad issue references identify preflight conflicts, not publication
        // evidence. Reuse requires this run's exact repository/head/base.
        for (const pull of data) {
          if (typeof pull.base?.ref !== "string") {
            throw new GitHubRequestError(`GitHub PR #${pull.number} for issue #${issueNumber} has a missing base; cannot verify repository/head/base. Inspect before publication.`);
          }
          const exact = pull.head.ref === expected.head && pull.head.repo?.full_name === `${this.owner}/${this.repo}` &&
            pull.base.ref === expected.base && pull.base.repo?.full_name === `${this.owner}/${this.repo}`;
          if (exact) return { number: pull.number, url: pull.html_url };
          if (!conflict && (pull.head.ref === expected.head || matchOpenPullRequestForIssue([pull], issueNumber))) {
            conflict = { number: pull.number };
          }
        }
      }
      if (page > this.limits.maxPages) {
        if (data.length > 0) {
          throw new GitHubTruncatedError(`findOpenPullRequest #${issueNumber}`, this.limits.maxPages * this.limits.perPage, this.limits);
        }
        if (conflict) throw conflictError(conflict.number);
        return null;
      }
      if (data.length < this.limits.perPage) {
        if (conflict) throw conflictError(conflict.number);
        return null;
      }
    }
  }

  async createPullRequest(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<{ number: number; url: string }> {
    const { data } = await this.withRetry("createPullRequest", () =>
      this.octokit.pulls.create({
        owner: this.owner,
        repo: this.repo,
        title: input.title,
        head: input.head,
        base: input.base,
        body: input.body,
        request: this.requestOptions()
      }), false
    );
    return { number: data.number, url: data.html_url };
  }

  private requestOptions() {
    const cancellation = currentExecution()?.controller.signal;
    const timeout = AbortSignal.timeout(30_000);
    return { signal: cancellation ? AbortSignal.any([cancellation, timeout]) : timeout };
  }

  /**
   * Bounded retry with exponential backoff and jitter. Retries rate-limit
   * (429 / rate-limited 403), server (5xx) and network (no status) failures
   * only; authentication, validation and other 4xx errors fail immediately.
   * Exhaustion throws with the operation label and attempt count so the
   * blocker/status surface stays diagnosable.
   */
  private async withRetry<T>(label: string, attempt: () => Promise<T>, readOnly = true): Promise<T> {
    // Writes may have succeeded remotely. Never replay a POST/PATCH on an
    // ambiguous response; publication reconciles on resume before creating.
    const maxAttempts = readOnly ? 1 + Math.max(0, this.limits.maxRetries) : 1;
    let lastError: unknown;
    let attempts = 0;
    let waitedMs = 0;
    for (let index = 1; index <= maxAttempts; index += 1) {
      assertRunning();
      attempts = index;
      try {
        const result = await attempt();
        assertRunning();
        return result;
      } catch (error) {
        assertRunning();
        if (error instanceof RunCancelledError) throw error;
        lastError = error;
        if (!isRetryableGitHubError(error) || index === maxAttempts) break;
        const backoff = Math.max(this.limits.baseDelayMs * 2 ** (index - 1) + Math.floor(Math.random() * 250), retryAfterMs(error));
        // Bound total sleep, but never violate a server cooldown to fit it.
        if (waitedMs + backoff > 60_000) break;
        waitedMs += backoff;
        await this.sleep(backoff);
      }
    }
    const status = requestStatus(lastError);
    const detail = isRateLimitError(lastError) ? "rate-limited; retry later or check quota" :
      status === 401 || status === 403 ? "authentication/permission failure" : status ? `HTTP ${status}` : "network/transport failure";
    throw new GitHubRequestError(`GitHub API ${label} failed after ${attempts} attempt(s): ${detail}.${readOnly ? "" : " Write outcome may be ambiguous; inspect/reconcile before retrying."}`);
  }
}

function requestStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

function isRateLimitError(error: unknown): boolean {
  if (requestStatus(error) === 429) return true;
  if (requestStatus(error) !== 403) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /rate limit|secondary rate|abuse detection/i.test(message) || responseHeaders(error)["x-ratelimit-remaining"] === "0";
}

function responseHeaders(error: unknown): Record<string, string | undefined> {
  return (error as { response?: { headers?: Record<string, string> } } | null)?.response?.headers ?? {};
}

function retryAfterMs(error: unknown): number {
  const headers = responseHeaders(error);
  const retry = headers["retry-after"];
  if (retry !== undefined) {
    const ms = /^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
    if (Number.isFinite(ms)) return Math.max(0, ms);
  }
  if (headers["x-ratelimit-remaining"] === "0" && headers["x-ratelimit-reset"]) {
    const ms = Number(headers["x-ratelimit-reset"]) * 1000 - Date.now();
    if (Number.isFinite(ms)) return Math.max(0, ms);
  }
  return isRateLimitError(error) ? 60_000 : 0;
}

function isRetryableGitHubError(error: unknown): boolean {
  const status = requestStatus(error);
  if (status === undefined) return true;
  if (status === 429) return true;
  if (status >= 500) return true;
  if (status === 403 && isRateLimitError(error)) return true;
  return false;
}
