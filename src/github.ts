import { Octokit } from "@octokit/rest";

export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  state: string;
}

export interface GitHubPort {
  getIssue(issueNumber: number): Promise<GitHubIssue>;
  updateIssue?(issueNumber: number, input: { body: string }): Promise<void>;
  comment(issueNumber: number, body: string): Promise<void>;
  latestDecision(issueNumber: number, sinceIso?: string): Promise<string | null>;
  findOpenPullRequestForIssue(issueNumber: number): Promise<{ number: number; url: string } | null>;
  createPullRequest(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<{ number: number; url: string }>;
}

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
  user?: { login?: string } | null;
  body?: string | null;
  created_at?: string;
}

interface PullShape {
  number: number;
  html_url: string;
  head: { ref: string };
  body?: string | null;
}

/**
 * Pure owner-decision selection over an already-fetched comment window.
 * Kept separate from pagination so the filtering semantics stay unit-testable:
 * only the repository-owner account counts, replies anchor to the latest
 * owner-authored decision request, and only `/decision ` replies after that
 * anchor qualify (last one wins).
 */
export function selectDecisionComment(
  comments: IssueCommentShape[],
  owner: string,
  sinceIso?: string
): string | null {
  // Anchor replies to the latest owner-authored decision request. This is more
  // robust than relying only on local state timestamps: a process may refresh
  // local metadata after the owner already replied from their phone.
  const latestRequest = comments
    .filter((comment) => comment.user?.login === owner)
    .filter((comment) => (comment.body ?? "").trim().toLowerCase().startsWith("## owner decision required"))
    .at(-1);
  const threshold = latestRequest?.created_at ?? sinceIso;

  const candidates = comments
    .filter((comment) => comment.user?.login === owner)
    .filter((comment) => !threshold || new Date(comment.created_at ?? 0) > new Date(threshold))
    .map((comment) => (comment.body ?? "").trim())
    .filter((body) => body.toLowerCase().startsWith("/decision "));

  if (!candidates.length) return null;
  return candidates.at(-1)!.slice("/decision ".length).trim() || null;
}

/**
 * Pure open-PR matching over an already-fetched PR page. A PR is reused only
 * on an exact issue/branch-safe match: the issue branch prefix or an explicit
 * close/fix/resolve reference to this exact issue number.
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
  private readonly limits: GitHubLimits;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    repository: string,
    token = process.env.GITHUB_TOKEN,
    limits?: Partial<GitHubLimits>,
    dependencies?: { octokit?: Octokit; sleep?: (ms: number) => Promise<void> }
  ) {
    if (!token) throw new Error("GITHUB_TOKEN is required.");
    const [owner, repo] = repository.split("/");
    if (!owner || !repo) throw new Error(`Invalid repository: ${repository}`);
    this.owner = owner;
    this.repo = repo;
    this.octokit = dependencies?.octokit ?? new Octokit({ auth: token });
    this.limits = { ...DEFAULT_GITHUB_LIMITS, ...limits };
    this.sleep = dependencies?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async getIssue(issueNumber: number): Promise<GitHubIssue> {
    const { data } = await this.withRetry(`getIssue #${issueNumber}`, () =>
      this.octokit.issues.get({
        owner: this.owner,
        repo: this.repo,
        issue_number: issueNumber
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

  async comment(issueNumber: number, body: string): Promise<void> {
    await this.withRetry(`comment #${issueNumber}`, () =>
      this.octokit.issues.createComment({
        owner: this.owner,
        repo: this.repo,
        issue_number: issueNumber,
        body
      })
    );
  }

  async updateIssue(issueNumber: number, input: { body: string }): Promise<void> {
    await this.withRetry(`updateIssue #${issueNumber}`, () =>
      this.octokit.issues.update({
        owner: this.owner,
        repo: this.repo,
        issue_number: issueNumber,
        body: input.body
      })
    );
  }

  async latestDecision(issueNumber: number, sinceIso?: string): Promise<string | null> {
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
          ...(sinceIso ? { since: sinceIso } : {})
        })
      );
      if (page > this.limits.maxPages) {
        // Existence probe: any item proves unexamined comments exist beyond
        // the window, so the anchor or a newer decision could be missed.
        if (data.length > 0) {
          throw new GitHubTruncatedError(`latestDecision #${issueNumber}`, comments.length, this.limits);
        }
        return selectDecisionComment(comments, this.owner, sinceIso);
      }
      comments.push(...data);
      if (data.length < this.limits.perPage) {
        return selectDecisionComment(comments, this.owner, sinceIso);
      }
    }
  }

  async findOpenPullRequestForIssue(issueNumber: number): Promise<{ number: number; url: string } | null> {
    // Deliberately list-based (not search): the search index is eventually
    // consistent and could miss a just-created PR, causing duplicates. Pages
    // are checked incrementally so an early match avoids further requests,
    // and a final existence probe distinguishes an exact page-multiple (safe)
    // from a genuinely overflowing collection (block). Callers must not cache
    // a null across stages: finalization re-checks because publication
    // evidence must reflect current state, not preflight.
    for (let page = 1; ; page += 1) {
      const { data } = await this.withRetry(`findOpenPullRequest #${issueNumber} page ${page}`, () =>
        this.octokit.pulls.list({
          owner: this.owner,
          repo: this.repo,
          state: "open",
          per_page: this.limits.perPage,
          page
        })
      );
      // An exact branch/body match is safe to return wherever it is found;
      // the cap only guards the no-match answer against missed PRs.
      const match = matchOpenPullRequestForIssue(data, issueNumber);
      if (match) return match;
      if (page > this.limits.maxPages) {
        if (data.length > 0) {
          throw new GitHubTruncatedError(`findOpenPullRequest #${issueNumber}`, this.limits.maxPages * this.limits.perPage, this.limits);
        }
        return null;
      }
      if (data.length < this.limits.perPage) return null;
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
        body: input.body
      })
    );
    return { number: data.number, url: data.html_url };
  }

  /**
   * Bounded retry with exponential backoff and jitter. Retries rate-limit
   * (429 / rate-limited 403), server (5xx) and network (no status) failures
   * only; authentication, validation and other 4xx errors fail immediately.
   * Exhaustion throws with the operation label and attempt count so the
   * blocker/status surface stays diagnosable.
   */
  private async withRetry<T>(label: string, attempt: () => Promise<T>): Promise<T> {
    const maxAttempts = 1 + Math.max(0, this.limits.maxRetries);
    let lastError: unknown;
    for (let index = 1; index <= maxAttempts; index += 1) {
      try {
        return await attempt();
      } catch (error) {
        lastError = error;
        if (!isRetryableGitHubError(error) || index === maxAttempts) break;
        const backoff = this.limits.baseDelayMs * 2 ** (index - 1) + Math.floor(Math.random() * 250);
        await this.sleep(backoff);
      }
    }
    const detail = lastError instanceof Error ? lastError.message : String(lastError);
    const rateHint = isRateLimitError(lastError) ? " (rate-limited; retry later or check quota)" : "";
    throw new Error(`GitHub API ${label} failed after ${maxAttempts} attempt(s)${rateHint}: ${detail}`);
  }
}

function requestStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

function isRateLimitError(error: unknown): boolean {
  if (requestStatus(error) === 429) return true;
  if (requestStatus(error) !== 403) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /rate limit/i.test(message);
}

function isRetryableGitHubError(error: unknown): boolean {
  const status = requestStatus(error);
  if (status === undefined) return true;
  if (status === 429) return true;
  if (status >= 500) return true;
  if (status === 403 && isRateLimitError(error)) return true;
  return false;
}
