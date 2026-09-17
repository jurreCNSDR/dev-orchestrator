import { execFile } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  InvalidRepositoryPathError,
  formatResolvedPaths,
  normalizeConfigPaths,
  resolvedPathMismatch,
  resolveRepositoryPaths
} from "../src/paths.js";
import { WorkflowRunner } from "../src/runner.js";
import { StateStore } from "../src/state.js";
import type { OrchestratorConfig } from "../src/config.js";
import type { GitHubPort } from "../src/github.js";
import type { CodingHarness } from "../src/harness.js";
import type { PlanResult, RunState } from "../src/types.js";

const execFileAsync = promisify(execFile);
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dev-orchestrator-paths-"));
  temporaryDirectories.push(root);
  return root;
}

async function createRepo(root: string, name = "repo"): Promise<string> {
  const repositoryPath = join(root, name);
  await mkdir(join(repositoryPath, "docs"), { recursive: true });
  await git(repositoryPath, ["init", "-b", "main"]);
  await git(repositoryPath, ["config", "user.email", "paths@example.test"]);
  await git(repositoryPath, ["config", "user.name", "Paths Test"]);
  await writeFile(join(repositoryPath, "docs", "BACKLOG.md"), "# Backlog\n\n- [ ] #1 — First\n", "utf8");
  await writeFile(join(repositoryPath, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
  await git(repositoryPath, ["add", "-A"]);
  await git(repositoryPath, ["commit", "-m", "fixture"]);
  return repositoryPath;
}

describe("repository and record path boundaries", () => {
  it("accepts valid relative record paths and reports normalized locations", async () => {
    const root = await temporaryRoot();
    await createRepo(root);
    const resolved = await resolveRepositoryPaths({
      repositoryPath: "repo",
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      baseDir: root
    });
    expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
    expect(resolved.changelogRel).toBe(join("docs", "CHANGELOG.md"));
    expect(await readFile(resolved.backlogAbs, "utf8")).toContain("- [ ] #1");
    const summary = formatResolvedPaths(resolved);
    expect(summary).toContain(resolved.repositoryRoot);
    expect(summary).toContain(resolved.backlogAbs);
    expect(summary).toContain(resolved.changelogAbs);
  });

  it("accepts absolute record paths that stay inside the repository", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const resolved = await resolveRepositoryPaths({
      repositoryPath,
      backlogPath: join(repositoryPath, "docs", "BACKLOG.md"),
      changelogPath: join(repositoryPath, "docs", "CHANGELOG.md")
    });
    expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
  });

  it("rejects relative traversal outside the repository root", async () => {
    const root = await temporaryRoot();
    await createRepo(root);
    await expect(resolveRepositoryPaths({
      repositoryPath: "repo",
      backlogPath: "../outside.md",
      changelogPath: "docs/CHANGELOG.md",
      baseDir: root
    })).rejects.toThrow(/escapes the repository root/);
  });

  it("rejects absolute escape paths", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "/etc/hosts",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/escapes the repository root/);
  });

  it("rejects record paths inside an unrelated repository", async () => {
    const root = await temporaryRoot();
    const first = await createRepo(root, "first");
    const second = await createRepo(root, "second");
    await expect(resolveRepositoryPaths({
      repositoryPath: first,
      backlogPath: join(second, "docs", "BACKLOG.md"),
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/escapes the repository root/);
  });

  it("rejects a symlinked repository root", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const link = join(root, "repo-link");
    await symlink(repositoryPath, link);
    await expect(resolveRepositoryPaths({
      repositoryPath: link,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toBeInstanceOf(InvalidRepositoryPathError);
    await expect(resolveRepositoryPaths({
      repositoryPath: link,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/symlink/);
  });

  it("rejects a symlinked record file", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const outside = join(root, "outside.md");
    await writeFile(outside, "outside", "utf8");
    await rm(join(repositoryPath, "docs", "BACKLOG.md"));
    await symlink(outside, join(repositoryPath, "docs", "BACKLOG.md"));
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/symlink/);
  });

  it("rejects record paths that canonically escape through a linked directory", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const outside = join(root, "outside-docs");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "BACKLOG.md"), "# Elsewhere\n", "utf8");
    await writeFile(join(outside, "CHANGELOG.md"), "# Elsewhere\n", "utf8");
    await rm(join(repositoryPath, "docs"), { recursive: true });
    await symlink(outside, join(repositoryPath, "docs"));
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/symlink/);
  });

  it("rejects missing record files before preflight", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/MISSING.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/does not exist/);
  });

  it("rejects directories used as record paths", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/not a regular file/);
  });

  it("rejects directories that are not Git worktrees", async () => {
    const root = await temporaryRoot();
    const plain = join(root, "plain");
    await mkdir(join(plain, "docs"), { recursive: true });
    await writeFile(join(plain, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
    await writeFile(join(plain, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
    await expect(resolveRepositoryPaths({
      repositoryPath: plain,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/not an existing Git worktree/);
  });

  it("rejects a repository subdirectory that is not the worktree top level", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    await expect(resolveRepositoryPaths({
      repositoryPath: join(repositoryPath, "docs"),
      backlogPath: "BACKLOG.md",
      changelogPath: "CHANGELOG.md"
    })).rejects.toThrow(/top level/);
  });

  it("rejects invalid record paths without GitHub, Git-operation, harness or state mutation", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const githubCalls: string[] = [];
    const harnessCalls: string[] = [];
    const gitCalls: string[] = [];
    const failGit = async (...args: unknown[]): Promise<never> => {
      gitCalls.push(JSON.stringify(args));
      throw new Error("Git operations must not run before path validation.");
    };
    const github: GitHubPort = {
      getIssue: async (issueNumber: number) => {
        githubCalls.push(`getIssue ${issueNumber}`);
        return { number: issueNumber, title: "Fixture", body: "", state: "open" };
      },
      comment: async () => {
        githubCalls.push("comment");
      },
      latestDecision: async () => {
        githubCalls.push("latestDecision");
        return null;
      },
      findOpenPullRequestForIssue: async () => {
        githubCalls.push("findOpenPullRequestForIssue");
        return null;
      },
      createPullRequest: async () => {
        githubCalls.push("createPullRequest");
        return { number: 1, url: "https://example.test/pulls/1" };
      }
    };
    const failHarness = async (stage: string): Promise<never> => {
      harnessCalls.push(stage);
      throw new Error(`Harness stage ${stage} must not run before path validation.`);
    };
    const harness: CodingHarness = {
      refine: async () => failHarness("refine"),
      plan: async () => failHarness("plan"),
      implement: async () => failHarness("implement"),
      review: async () => failHarness("review"),
      remediate: async () => failHarness("remediate"),
      verify: async () => failHarness("verify")
    };
    const config: OrchestratorConfig = {
      repository: "example/repository",
      repositoryPath,
      statePath: join(root, "state", "run.json"),
      backlogPath: "../outside.md",
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: [],
      preflight: { requiredEnv: [], commands: [] },
      modelPolicy: {}
    };
    const stateStore = new StateStore(config.statePath);
    const runner = new WorkflowRunner(config, {
      github,
      harness,
      stateStore,
      git: {
        isRepositoryClean: failGit,
        changedFilesBetween: failGit,
        workingTreeFiles: failGit,
        headSha: failGit,
        parentSha: failGit,
        fileAtCommit: failGit,
        commitAll: failGit,
        pushBranch: failGit
      }
    });

    await expect(runner.runIssue(1)).rejects.toBeInstanceOf(InvalidRepositoryPathError);
    expect(githubCalls).toEqual([]);
    expect(harnessCalls).toEqual([]);
    expect(gitCalls).toEqual([]);
    expect(await stateStore.load()).toBeNull();
  });

  it("rejects a spoofed .git file pointing at an unrelated repository", async () => {
    const root = await temporaryRoot();
    const victim = await createRepo(root, "victim");
    const attacker = join(root, "attacker");
    await mkdir(join(attacker, "docs"), { recursive: true });
    await writeFile(join(attacker, ".git"), `gitdir: ${join(victim, ".git")}\n`, "utf8");
    await writeFile(join(attacker, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
    await writeFile(join(attacker, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
    await expect(resolveRepositoryPaths({
      repositoryPath: attacker,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    // The victim's .git is a real directory, so the spoof passes the
    // directory gate and must fail on the missing worktree admin shape.
    })).rejects.toThrow(/commondir/);
  });

  it("rejects a .git file pointing at a non-directory", async () => {
    const root = await temporaryRoot();
    const victim = await createRepo(root, "victim");
    const attacker = join(root, "attacker");
    await mkdir(join(attacker, "docs"), { recursive: true });
    await writeFile(join(attacker, ".git"), `gitdir: ${join(victim, "docs", "BACKLOG.md")}\n`, "utf8");
    await writeFile(join(attacker, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
    await writeFile(join(attacker, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
    await expect(resolveRepositoryPaths({
      repositoryPath: attacker,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/linked-worktree admin dir/);
  });

  it("rejects a forged linked-worktree admin dir outside any worktrees folder", async () => {
    const root = await temporaryRoot();
    const victim = await createRepo(root, "victim");
    const attacker = join(root, "attacker");
    const admin = join(attacker, "admin");
    await mkdir(join(attacker, "docs"), { recursive: true });
    await mkdir(admin, { recursive: true });
    // Forged shape: commondir points at the victim, gitdir back-points at
    // the attacker, all from an attacker-owned directory that is not under
    // any commondir worktrees folder.
    await writeFile(join(admin, "commondir"), join(victim, ".git"), "utf8");
    await writeFile(join(attacker, ".git"), `gitdir: ${admin}\n`, "utf8");
    await writeFile(join(admin, "gitdir"), join(attacker, ".git"), "utf8");
    await writeFile(join(attacker, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
    await writeFile(join(attacker, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
    await expect(resolveRepositoryPaths({
      repositoryPath: attacker,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/worktrees/);
  });

  it("rejects an oversized .git pointer file", async () => {
    const root = await temporaryRoot();
    const repositoryPath = join(root, "repo");
    await mkdir(join(repositoryPath, "docs"), { recursive: true });
    await writeFile(join(repositoryPath, ".git"), `${"gitdir: x".padEnd(5000, "x")}\n`, "utf8");
    await writeFile(join(repositoryPath, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
    await writeFile(join(repositoryPath, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/bounded regular file/);
  });

  it("rejects existing record paths reached through a linked directory", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const outside = join(root, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "note.md"), "outside\n", "utf8");
    await mkdir(join(repositoryPath, "docs", "sub"), { recursive: true });
    await rm(join(repositoryPath, "docs", "sub"), { recursive: true });
    await symlink(outside, join(repositoryPath, "docs", "sub"));
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/sub/note.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/symlink/);
  });

  it("rejects missing record paths reached through a linked directory", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const outside = join(root, "outside");
    await mkdir(outside, { recursive: true });
    await mkdir(join(repositoryPath, "docs", "sub"), { recursive: true });
    await rm(join(repositoryPath, "docs", "sub"), { recursive: true });
    await symlink(outside, join(repositoryPath, "docs", "sub"));
    // The ancestor link must be reported, not a plain missing-file error.
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/sub/missing.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/ancestor is a symlink/);
  });
  it("rejects a .git file pointing at a missing gitdir", async () => {
    const root = await temporaryRoot();
    const repositoryPath = join(root, "repo");
    await mkdir(join(repositoryPath, "docs"), { recursive: true });
    await writeFile(join(repositoryPath, ".git"), "gitdir: /nonexistent/worktree-admin\n", "utf8");
    await writeFile(join(repositoryPath, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
    await writeFile(join(repositoryPath, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toThrow(/gitdir does not exist/);
  });

  it("rejects unreadable record files before preflight", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const backlog = join(repositoryPath, "docs", "BACKLOG.md");
    await chmod(backlog, 0o000);
    try {
      await expect(resolveRepositoryPaths({
        repositoryPath,
        backlogPath: "docs/BACKLOG.md",
        changelogPath: "docs/CHANGELOG.md"
      })).rejects.toThrow(/not readable/);
    } finally {
      await chmod(backlog, 0o644);
    }
  });

  it("normalizes configuration in place to canonical paths", async () => {
    const root = await temporaryRoot();
    await createRepo(root);
    const config: OrchestratorConfig = {
      repository: "example/repository",
      repositoryPath: "repo",
      backlogPath: "./docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: [],
      preflight: { requiredEnv: [], commands: [] },
      modelPolicy: {}
    };
    const resolved = await normalizeConfigPaths(config, root);
    expect(config.repositoryPath).toBe(resolved.repositoryRoot);
    expect(config.backlogPath).toBe(join("docs", "BACKLOG.md"));
    expect(config.changelogPath).toBe(join("docs", "CHANGELOG.md"));
  });

  it("compares saved run paths against re-resolved configuration", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const resolved = await resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    const saved = {
      repositoryRoot: resolved.repositoryRoot,
      backlogRel: resolved.backlogRel,
      changelogRel: resolved.changelogRel
    };
    expect(resolvedPathMismatch(resolved, saved)).toBeNull();
    expect(resolvedPathMismatch(resolved, { ...saved, repositoryRoot: "/elsewhere" })).toContain("repository root");
    expect(resolvedPathMismatch(resolved, { ...saved, backlogRel: "other.md" })).toContain("backlog path");
    expect(resolvedPathMismatch(resolved, { ...saved, changelogRel: "other.md" })).toContain("changelog path");
  });
});

describe("resume path-boundary enforcement", () => {
  function baseConfig(root: string, repositoryPath: string, backlogPath = "docs/BACKLOG.md"): OrchestratorConfig {
    return {
      repository: "example/repository",
      repositoryPath,
      statePath: join(root, "state", "run.json"),
      backlogPath,
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: [],
      preflight: { requiredEnv: [], commands: [] },
      modelPolicy: {}
    };
  }

  function savedState(overrides: Partial<RunState> = {}): RunState {
    const now = new Date().toISOString();
    return {
      schemaVersion: 1,
      repository: "example/repository",
      repositoryPath: ".",
      issueNumber: 1,
      issueTitle: "Fixture",
      state: "PLANNING",
      branch: "issue/1-fixture",
      policy: {
        requirements: {
          normalImplementationFlow: true,
          ownerDecisionFirst: false,
          freshIndependentReview: false,
          adversarialSecurityReview: false,
          browserVerification: "no",
          migrationVerification: "no",
          externalServiceVerification: "no",
          productionCredentialsRequired: false,
          ownerMergeRequired: true
        },
        validation: [],
        risk: "normal",
        dependencies: []
      },
      reviewCycle: 0,
      verificationRemediationCycle: 0,
      reviews: [],
      specialVerifications: [],
      ownerDecisions: [],
      createdAt: now,
      updatedAt: now,
      ...overrides
    };
  }

  function countingAdapters() {
    const fetchedIssues: number[] = [];
    const comments: string[] = [];
    const harnessCalls: string[] = [];
    const github: GitHubPort = {
      getIssue: async (issueNumber: number) => {
        fetchedIssues.push(issueNumber);
        return { number: issueNumber, title: "Fixture", body: "", state: "open" };
      },
      comment: async (_issueNumber: number, body: string) => {
        comments.push(body);
      },
      latestDecision: async () => null,
      findOpenPullRequestForIssue: async () => null,
      createPullRequest: async () => ({ number: 1, url: "https://example.test/pulls/1" })
    };
    const plan: PlanResult = {
      status: "READY",
      plan: ["Fixture plan."],
      affectedAreas: ["fixture"],
      risks: [],
      verificationPlan: []
    };
    const failHarness = async (stage: string): Promise<never> => {
      harnessCalls.push(stage);
      throw new Error(`Unexpected harness stage ${stage}.`);
    };
    const harness: CodingHarness = {
      refine: async () => failHarness("refine"),
      plan: async () => {
        harnessCalls.push("plan");
        return plan;
      },
      implement: async () => failHarness("implement"),
      review: async () => failHarness("review"),
      remediate: async () => failHarness("remediate"),
      verify: async () => failHarness("verify")
    };
    return { fetchedIssues, comments, harnessCalls, github, harness };
  }

  it("blocks resume before any GitHub read when the repository changed", async () => {
    const root = await temporaryRoot();
    const first = await createRepo(root, "first");
    await createRepo(root, "second");
    const resolved = await resolveRepositoryPaths({
      repositoryPath: first,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    const config = baseConfig(root, join(root, "second"));
    const stateStore = new StateStore(config.statePath);
    await stateStore.save(savedState({
      repositoryPath: first,
      resolvedPaths: {
        repositoryRoot: resolved.repositoryRoot,
        backlogRel: resolved.backlogRel,
        changelogRel: resolved.changelogRel
      }
    }));
    const adapters = countingAdapters();
    await new WorkflowRunner(config, { ...adapters, stateStore }).resume();

    const blocked = (await stateStore.load())!;
    expect(blocked.state).toBe("BLOCKED");
    expect(blocked.blockedReason).toContain("no longer match");
    expect(adapters.fetchedIssues).toEqual([]);
    expect(adapters.harnessCalls).toEqual([]);
    expect(adapters.comments).toHaveLength(1);
    expect(adapters.comments[0]).toContain("Workflow blocked");
  });

  it("continues resume when the saved paths still match", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const resolved = await resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    const config = baseConfig(root, repositoryPath);
    const stateStore = new StateStore(config.statePath);
    await stateStore.save(savedState({
      repositoryPath,
      resolvedPaths: {
        repositoryRoot: resolved.repositoryRoot,
        backlogRel: resolved.backlogRel,
        changelogRel: resolved.changelogRel
      }
    }));
    const adapters = countingAdapters();
    await new WorkflowRunner(config, { ...adapters, stateStore }).resume();

    // The paths check passes, so the run proceeds into planning and only
    // stops later at isolated worktree creation (the fixture has no origin).
    expect(adapters.fetchedIssues).toEqual([1]);
    const state = (await stateStore.load())!;
    expect(state.state).toBe("BLOCKED");
    expect(state.blockedReason).toContain("isolated worktree");
    expect(state.blockedReason).not.toContain("no longer match");
  });

  it("blocks legacy runs even when the repository is unchanged", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const config = baseConfig(root, repositoryPath);
    const stateStore = new StateStore(config.statePath);
    await stateStore.save(savedState({ repositoryPath }));
    const adapters = countingAdapters();
    await new WorkflowRunner(config, { ...adapters, stateStore }).resume();

    expect(adapters.fetchedIssues).toEqual([]);
    const state = (await stateStore.load())!;
    expect(state.resolvedPaths).toBeUndefined();
    expect(state.state).toBe("BLOCKED");
    expect(adapters.harnessCalls).toEqual([]);
  });

  it("blocks pre-boundary runs whose repository no longer matches", async () => {
    const root = await temporaryRoot();
    const first = await createRepo(root, "first");
    await createRepo(root, "second");
    const config = baseConfig(root, join(root, "second"));
    const stateStore = new StateStore(config.statePath);
    await stateStore.save(savedState({ repositoryPath: first }));
    const adapters = countingAdapters();
    await new WorkflowRunner(config, { ...adapters, stateStore }).resume();

    const blocked = (await stateStore.load())!;
    expect(blocked.state).toBe("BLOCKED");
    expect(blocked.blockedReason).toContain("predates repository path-boundary enforcement");
    expect(adapters.fetchedIssues).toEqual([]);
    expect(adapters.harnessCalls).toEqual([]);
  });
});
