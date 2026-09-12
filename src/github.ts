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

export class GitHubClient implements GitHubPort {
  private readonly octokit: Octokit;
  private readonly owner: string;
  private readonly repo: string;

  constructor(repository: string, token = process.env.GITHUB_TOKEN) {
    if (!token) throw new Error("GITHUB_TOKEN is required.");
    const [owner, repo] = repository.split("/");
    if (!owner || !repo) throw new Error(`Invalid repository: ${repository}`);
    this.owner = owner;
    this.repo = repo;
    this.octokit = new Octokit({ auth: token });
  }

  async getIssue(issueNumber: number): Promise<GitHubIssue> {
    const { data } = await this.octokit.issues.get({
      owner: this.owner,
      repo: this.repo,
      issue_number: issueNumber
    });
    if ("pull_request" in data) throw new Error(`#${issueNumber} is a pull request, not an issue.`);
    return {
      number: data.number,
      title: data.title,
      body: data.body ?? "",
      state: data.state
    };
  }

  async comment(issueNumber: number, body: string): Promise<void> {
    await this.octokit.issues.createComment({
      owner: this.owner,
      repo: this.repo,
      issue_number: issueNumber,
      body
    });
  }

  async updateIssue(issueNumber: number, input: { body: string }): Promise<void> {
    await this.octokit.issues.update({
      owner: this.owner,
      repo: this.repo,
      issue_number: issueNumber,
      body: input.body
    });
  }

  async latestDecision(issueNumber: number, sinceIso?: string): Promise<string | null> {
    const comments = await this.octokit.paginate(this.octokit.issues.listComments, {
      owner: this.owner,
      repo: this.repo,
      issue_number: issueNumber,
      per_page: 100
    });

    // Anchor replies to the latest owner-authored decision request. This is more
    // robust than relying only on local state timestamps: a process may refresh
    // local metadata after the owner already replied from their phone.
    const latestRequest = comments
      .filter((comment) => comment.user?.login === this.owner)
      .filter((comment) => (comment.body ?? "").trim().toLowerCase().startsWith("## owner decision required"))
      .at(-1);
    const threshold = latestRequest?.created_at ?? sinceIso;

    const candidates = comments
      .filter((comment) => comment.user?.login === this.owner)
      .filter((comment) => !threshold || new Date(comment.created_at) > new Date(threshold))
      .map((comment) => (comment.body ?? "").trim())
      .filter((body) => body.toLowerCase().startsWith("/decision "));

    if (!candidates.length) return null;
    return candidates.at(-1)!.slice("/decision ".length).trim() || null;
  }

  async findOpenPullRequestForIssue(issueNumber: number): Promise<{ number: number; url: string } | null> {
    const pulls = await this.octokit.paginate(this.octokit.pulls.list, {
      owner: this.owner,
      repo: this.repo,
      state: "open",
      per_page: 100
    });
    const issuePattern = new RegExp(`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s+#${issueNumber}\\b`, "i");
    const branchPrefix = `issue/${issueNumber}-`;
    const match = pulls.find((pull) => pull.head.ref.startsWith(branchPrefix) || issuePattern.test(pull.body ?? ""));
    return match ? { number: match.number, url: match.html_url } : null;
  }

  async createPullRequest(input: {
    title: string;
    head: string;
    base: string;
    body: string;
  }): Promise<{ number: number; url: string }> {
    const { data } = await this.octokit.pulls.create({
      owner: this.owner,
      repo: this.repo,
      title: input.title,
      head: input.head,
      base: input.base,
      body: input.body
    });
    return { number: data.number, url: data.html_url };
  }
}
