import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runPreflight } from "../src/preflight.js";
import { compileIssueExecutionPolicy } from "../src/workflow-requirements.js";
import type { OrchestratorConfig } from "../src/config.js";
import type { GitHubPort } from "../src/github.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("publication preflight", () => {
  it.each([
    { row: "- [ ] #42 — Work\n", title: "Bound the Codex invocation", blocked: false },
    { row: "- [x] #42 — Work\n", title: "Bound the Codex invocation", blocked: false },
    { row: "- [ ] #99 — Other\n", title: "Implemented by Codex", blocked: true },
  ])("checks backlog row and title: $row / $title", async ({ row, title, blocked }) => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    dirs.push(root);
    await writeFile(join(root, "BACKLOG.md"), row);
    const result = await check(root, title);
    expect(result.passed).toBe(!blocked);
    if (blocked) {
      expect(result.blockers).toHaveLength(2);
      expect(result.blockers[0]).toContain('BACKLOG.md at origin/main. Add "- [ ] #42 — ..."');
      expect(result.blockers[1]).toContain('"Implemented by Codex"');
    } else {
      expect(result.evidence.join("\n")).toContain("Owner-decision account: @owner");
    }
  });

  it("blocks if the backlog cannot be read during preflight", async () => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    dirs.push(root);
    const result = await check(root, "Clean title");
    expect(result.passed).toBe(false);
    expect(result.blockers).toEqual([expect.stringContaining("Could not read configured backlog BACKLOG.md at origin/main")]);
  });
});

describe("owner-decision account preflight (issue #30)", () => {
  it("passes a user-owned repository with the default decider", async () => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    dirs.push(root);
    await writeFile(join(root, "BACKLOG.md"), "- [ ] #42 — Work\n");
    const result = await check(root, "Clean title", { ownerType: "User" });
    expect(result.passed).toBe(true);
    expect(result.evidence.join("\n")).toContain("Owner-decision account: @owner (repository owner).");
  });

  it("passes an organisation-owned repository with a configured decider without a lookup", async () => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    dirs.push(root);
    await writeFile(join(root, "BACKLOG.md"), "- [ ] #42 — Work\n");
    let lookups = 0;
    const result = await check(root, "Clean title", {
      decisionOwner: "human-decider",
      ownerType: () => { lookups += 1; return "Organization" as const; }
    });
    expect(result.passed).toBe(true);
    expect(result.evidence.join("\n")).toContain("Owner-decision account: @human-decider (configured decisionOwner).");
    expect(lookups).toBe(0);
  });

  it("blocks an organisation-owned repository without a configured decider", async () => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    dirs.push(root);
    await writeFile(join(root, "BACKLOG.md"), "- [ ] #42 — Work\n");
    const result = await check(root, "Clean title", { ownerType: "Organization" });
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toContain("organisation-owned");
    expect(result.blockers.join("\n")).toContain("decisionOwner");
  });

  it("blocks an unestablished decider before any write-capable work", async () => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    dirs.push(root);
    await writeFile(join(root, "BACKLOG.md"), "- [ ] #42 — Work\n");
    const result = await check(root, "Clean title", { decisionOwner: "-not-a-login-", repository: "owner/repo" });
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toContain("decisionOwner");
  });

  it("blocks an unknown repository owner type with the actionable decider message", async () => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    dirs.push(root);
    await writeFile(join(root, "BACKLOG.md"), "- [ ] #42 — Work\n");
    const result = await check(root, "Clean title", { ownerType: "Other" });
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toContain("cannot be established");
    expect(result.blockers.join("\n")).toContain("decisionOwner");
  });

  it("blocks when the repository owner type cannot be established", async () => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    dirs.push(root);
    await writeFile(join(root, "BACKLOG.md"), "- [ ] #42 — Work\n");
    const result = await check(root, "Clean title", {
      ownerType: () => { throw new Error("GitHub is unreachable"); }
    });
    expect(result.passed).toBe(false);
    expect(result.blockers.join("\n")).toContain("Could not establish the owner-decision account");
  });
});

async function check(root: string, title: string, options: {
  decisionOwner?: string;
  repository?: string;
  ownerType?: "User" | "Organization" | "Other" | (() => "User" | "Organization" | "Other" | Promise<"User" | "Organization" | "Other">);
} = {}) {
  const config = {
    repository: options.repository ?? "owner/repo", repositoryPath: root, backlogPath: "BACKLOG.md", changelogPath: "CHANGELOG.md",
    baseBranch: "main", maxReviewCycles: 2, maxVerificationRemediations: 1,
    validation: [], preflight: { requiredEnv: [], commands: [] }, modelPolicy: {},
    ...(options.decisionOwner !== undefined ? { decisionOwner: options.decisionOwner } : {})
  } satisfies OrchestratorConfig;
  const ownerType = options.ownerType ?? "User";
  return runPreflight({
    config, issue: { number: 42, title, body: "", state: "open" },
    policy: compileIssueExecutionPolicy("", config),
    pin: { worktree: root, gitDir: join(root, ".git") },
    git: {
      isRepositoryClean: async () => true,
      fetchBaseBranch: async (_pin, branch) => { expect(branch).toBe("main"); },
      fileAtCommit: async (_pin, commit, path) => {
        expect(commit).toBe("origin/main");
        return readFile(join(root, path), "utf8");
      }
    },
    github: {
      findOpenPullRequestForIssue: async () => null,
      getRepositoryOwnerType: async () => (typeof ownerType === "function" ? ownerType() : ownerType)
    } as unknown as GitHubPort
  });
}
