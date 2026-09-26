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

async function check(root: string, title: string) {
  const config = {
    repository: "owner/repo", repositoryPath: root, backlogPath: "BACKLOG.md", changelogPath: "CHANGELOG.md",
    baseBranch: "main", maxReviewCycles: 2, maxVerificationRemediations: 1,
    validation: [], preflight: { requiredEnv: [], commands: [] }, modelPolicy: {}
  } satisfies OrchestratorConfig;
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
    github: { findOpenPullRequestForIssue: async () => null } as unknown as GitHubPort
  });
}
