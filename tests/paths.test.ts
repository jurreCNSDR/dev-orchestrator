import { execFile } from "node:child_process";
import { chmod, lstat, mkdtemp, mkdir, readFile, realpath, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { GitPin } from "../src/git-env.js";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  InvalidRepositoryPathError,
  assertStatePathOutsideRepository,
  formatResolvedPaths,
  normalizeConfigPaths,
  resolvedPathMismatch,
  resolveRepositoryPaths
} from "../src/paths.js";
import { WorkflowRunner } from "../src/runner.js";
import { StateStore } from "../src/state.js";
import { expectedIssueWorktreePath, parseWorktreeListPorcelainZ } from "../src/git-identity.js";
import { commitAll, createIssueWorktree, headSha, isRepositoryClean, removeCreatedWorktree } from "../src/git.js";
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

/** Validation-equivalent pin for a main-checkout fixture (canonical root + its `.git` dir). */
async function pinFor(repositoryPath: string): Promise<GitPin> {
  const root = await realpath(repositoryPath);
  return { worktree: root, gitDir: join(root, ".git") };
}

/** Validation-equivalent pin for a linked-worktree fixture, read before any conflict is planted. */
async function linkedPinFor(worktreePath: string): Promise<GitPin> {
  const gitDir = (await execFileAsync("git", ["rev-parse", "--absolute-git-dir"], { cwd: worktreePath })).stdout.trim();
  return { worktree: await realpath(worktreePath), gitDir };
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

  it("accepts a state path outside the repository root", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const resolved = await resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      statePath: join(root, "state", "run.json")
    });
    expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
  });

  it("rejects a state path that resolves inside the repository root", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      statePath: join(repositoryPath, ".dev-orchestrator", "run.json")
    })).rejects.toThrow(/inside the target repository/);
    await expect(resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      statePath: join(repositoryPath, ".dev-orchestrator", "run.json")
    })).rejects.toThrow(/uncommitted changes/);
  });

  it("rejects a relative state path inside the repository", async () => {
    const root = await temporaryRoot();
    await createRepo(root);
    await expect(resolveRepositoryPaths({
      repositoryPath: "repo",
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      statePath: join("repo", ".dev-orchestrator", "run.json"),
      baseDir: root
    })).rejects.toBeInstanceOf(InvalidRepositoryPathError);
  });

  it("rejects a state path equal to the repository root", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    await expect(assertStatePathOutsideRepository(repositoryPath, repositoryPath, root))
      .rejects.toThrow(/inside the target repository/);
  });

  it("rejects an inside state path during config normalization", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const config: OrchestratorConfig = {
      repository: "example/repository",
      repositoryPath,
      statePath: join(repositoryPath, ".dev-orchestrator", "run.json"),
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: [],
      preflight: { requiredEnv: [], commands: [] },
      modelPolicy: {}
    };
    await expect(normalizeConfigPaths(config)).rejects.toThrow(/inside the target repository/);
  });

  it("rejects relative traversal outside the repository root", async () => {
    const root = await temporaryRoot();
    await createRepo(root);
    await expect(resolveRepositoryPaths({
      repositoryPath: "repo",
      backlogPath: "../outside.md",
      changelogPath: "docs/CHANGELOG.md",
      baseDir: root
    })).rejects.toThrow(/path traversal/);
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
      inspectDecision: async () => {
        githubCalls.push("inspectDecision");
        return { answer: null, nearMiss: null };
      },
      getRepositoryOwnerType: async () => {
        githubCalls.push("getRepositoryOwnerType");
        return "User" as const;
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
    inspectDecision: async () => ({ answer: null, nearMiss: null }),
    getRepositoryOwnerType: async () => "User" as const,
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

describe("resume path-boundary enforcement", () => {
  function baseConfig(root: string, repositoryPath: string, backlogPath = "docs/BACKLOG.md"): OrchestratorConfig {    return {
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

  it("rejects resume locally when the repository changed", async () => {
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
    const before = await readFile(stateStore.statePath, "utf8");
    const adapters = countingAdapters();
    await expect(new WorkflowRunner(config, { ...adapters, stateStore }).resume())
      .rejects.toBeInstanceOf(InvalidRepositoryPathError);

    // Local rejection only: byte-identical checkpoint, zero remote traffic.
    expect(await readFile(stateStore.statePath, "utf8")).toBe(before);
    expect(adapters.fetchedIssues).toEqual([]);
    expect(adapters.comments).toEqual([]);
    expect(adapters.harnessCalls).toEqual([]);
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

  it("rejects legacy runs without touching the checkpoint", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const config = baseConfig(root, repositoryPath);
    const stateStore = new StateStore(config.statePath);
    await stateStore.save(savedState({ repositoryPath }));
    const before = await readFile(stateStore.statePath, "utf8");
    const adapters = countingAdapters();
    await expect(new WorkflowRunner(config, { ...adapters, stateStore }).resume())
      .rejects.toThrow(/predates repository path-boundary enforcement/);

    expect(await readFile(stateStore.statePath, "utf8")).toBe(before);
    expect(adapters.fetchedIssues).toEqual([]);
    expect(adapters.comments).toEqual([]);
    expect(adapters.harnessCalls).toEqual([]);
  });

  it("rejects legacy runs whose repository no longer matches", async () => {
    const root = await temporaryRoot();
    const first = await createRepo(root, "first");
    await createRepo(root, "second");
    const config = baseConfig(root, join(root, "second"));
    const stateStore = new StateStore(config.statePath);
    await stateStore.save(savedState({ repositoryPath: first }));
    const before = await readFile(stateStore.statePath, "utf8");
    const adapters = countingAdapters();
    await expect(new WorkflowRunner(config, { ...adapters, stateStore }).resume())
      .rejects.toThrow(/predates repository path-boundary enforcement/);

    expect(await readFile(stateStore.statePath, "utf8")).toBe(before);
    expect(adapters.fetchedIssues).toEqual([]);
    expect(adapters.comments).toEqual([]);
    expect(adapters.harnessCalls).toEqual([]);
  });

  it("restores a waiting owner gate after configuration is restored", async () => {
    const root = await temporaryRoot();
    const first = await createRepo(root, "first");
    await createRepo(root, "second");
    const resolved = await resolveRepositoryPaths({
      repositoryPath: first,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    const decision = {
      category: "scope" as const,
      question: "May implementation proceed?",
      recommendation: "Yes.",
      durability: "issue-only" as const
    };
    const saved = savedState({
      repositoryPath: first,
      state: "WAITING_FOR_OWNER",
      // Match the conservative floor so policy merge preserves the gate.
      policy: {
        requirements: {
          normalImplementationFlow: true,
          ownerDecisionFirst: false,
          freshIndependentReview: true,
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
      plan: { status: "NEEDS_OWNER" as const, plan: ["Fixture plan."], affectedAreas: ["fixture"], risks: [], verificationPlan: [], decision },
      pendingDecision: decision,
      pendingDecisionComment: { id: 1, createdAt: "2026-01-01T00:00:00Z" },
      resolvedPaths: {
        repositoryRoot: resolved.repositoryRoot,
        backlogRel: resolved.backlogRel,
        changelogRel: resolved.changelogRel
      }
    });
    const mismatched = baseConfig(root, join(root, "second"));
    const mismatchedStore = new StateStore(mismatched.statePath);
    await mismatchedStore.save(saved);
    const before = await readFile(mismatchedStore.statePath, "utf8");
    await expect(new WorkflowRunner(mismatched, { ...countingAdapters(), stateStore: mismatchedStore }).resume())
      .rejects.toBeInstanceOf(InvalidRepositoryPathError);
    // Stage and pending decision survive the rejection byte-identically.
    expect(await readFile(mismatchedStore.statePath, "utf8")).toBe(before);

    // Restored configuration returns to the original owner gate instead of
    // inferring IMPLEMENTING: no decision posted, harness never implements.
    const restored = baseConfig(root, first);
    const restoredStore = new StateStore(restored.statePath);
    await restoredStore.save({ ...saved, repositoryPath: first });
    const adapters = countingAdapters();
    await expect(new WorkflowRunner(restored, { ...adapters, stateStore: restoredStore }).resume())
      .rejects.toThrow(/No owner `\/decision/);
    const recovered = (await restoredStore.load())!;
    expect(recovered.state).toBe("WAITING_FOR_OWNER");
    expect(recovered.pendingDecision).toMatchObject({ question: "May implementation proceed?" });
    expect(recovered.ownerDecisions).toEqual([]);
    expect(adapters.harnessCalls).not.toContain("implement");
  });

  it("preserves an ambiguous-write blocker across mismatch and restore", async () => {
    const root = await temporaryRoot();
    const first = await createRepo(root, "first");
    await createRepo(root, "second");
    const resolved = await resolveRepositoryPaths({
      repositoryPath: first,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    const ambiguity = "The previous implementation process ended with uncommitted changes but no completed structured result.";
    const saved = savedState({
      repositoryPath: first,
      state: "BLOCKED",
      blockedReason: ambiguity,
      plan: { status: "READY" as const, plan: ["Fixture plan."], affectedAreas: ["fixture"], risks: [], verificationPlan: [] },
      resolvedPaths: {
        repositoryRoot: resolved.repositoryRoot,
        backlogRel: resolved.backlogRel,
        changelogRel: resolved.changelogRel
      }
    });
    const mismatched = baseConfig(root, join(root, "second"));
    const mismatchedStore = new StateStore(mismatched.statePath);
    await mismatchedStore.save(saved);
    const before = await readFile(mismatchedStore.statePath, "utf8");
    await expect(new WorkflowRunner(mismatched, { ...countingAdapters(), stateStore: mismatchedStore }).resume())
      .rejects.toBeInstanceOf(InvalidRepositoryPathError);
    expect(await readFile(mismatchedStore.statePath, "utf8")).toBe(before);

    // Restored configuration resumes the original ambiguity handoff instead
    // of replacing it: no worktree exists, so recovery reports unavailability
    // while retaining the original explanation.
    const restored = baseConfig(root, first);
    const restoredStore = new StateStore(restored.statePath);
    await restoredStore.save(saved);
    const adapters = countingAdapters();
    await new WorkflowRunner(restored, { ...adapters, stateStore: restoredStore }).resume();
    const recovered = (await restoredStore.load())!;
    expect(recovered.state).toBe("BLOCKED");
    expect(recovered.blockedReason).toContain(ambiguity);
    expect(recovered.blockedReason).toContain("unavailable");
    expect(adapters.harnessCalls).toEqual([]);
  });

  it("restores a finalizing run after mismatch without redoing implementation", async () => {
    const root = await temporaryRoot();
    const first = await createRepo(root, "first");
    await createRepo(root, "second");
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(first, ["remote", "add", "origin", bare]);
    await git(first, ["push", "-u", "origin", "main"]);
    const resolved = await resolveRepositoryPaths({
      repositoryPath: first,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    // Real linked worktree at the exact expected location, on the expected branch.
    const worktreePath = expectedIssueWorktreePath(resolved.repositoryRoot, 1);
    await mkdir(join(worktreePath, ".."), { recursive: true });
    await git(first, ["worktree", "add", "-b", "issue/1-fixture", worktreePath]);
    const reviewedSha = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: worktreePath })).stdout.trim();
    const publicationReady = savedState({
      repositoryPath: first,
      state: "FINAL_VERIFY",
      branch: "issue/1-fixture",
      worktreePath,
      // Match the conservative floor so policy merge preserves the checkpoint.
      policy: {
        requirements: {
          normalImplementationFlow: true,
          ownerDecisionFirst: false,
          freshIndependentReview: true,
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
      baseSha: reviewedSha,
      implementationSha: reviewedSha,
      verificationSha: reviewedSha,
      reviewedSha,
      plan: { status: "READY" as const, plan: ["Fixture plan."], affectedAreas: ["fixture"], risks: [], verificationPlan: [] },
      execution: { status: "COMPLETED" as const, summary: "Did the fixture change.", validation: [], risks: [] },
      verification: { passed: true, checks: [] },
      resolvedPaths: {
        repositoryRoot: resolved.repositoryRoot,
        backlogRel: resolved.backlogRel,
        changelogRel: resolved.changelogRel
      }
    });

    // Mismatch rejects locally with the checkpoint untouched.
    const mismatched = baseConfig(root, join(root, "second"));
    const mismatchedStore = new StateStore(mismatched.statePath);
    await mismatchedStore.save(publicationReady);
    const before = await readFile(mismatchedStore.statePath, "utf8");
    await expect(new WorkflowRunner(mismatched, { ...countingAdapters(), stateStore: mismatchedStore }).resume())
      .rejects.toBeInstanceOf(InvalidRepositoryPathError);
    expect(await readFile(mismatchedStore.statePath, "utf8")).toBe(before);

    // Restored configuration continues through finalization to a
    // merge-ready PR without redoing reviewed implementation work.
    const restored = baseConfig(root, first);
    const restoredStore = new StateStore(restored.statePath);
    await restoredStore.save(publicationReady);
    const adapters = countingAdapters();
    adapters.harness.review = async () => {
      adapters.harnessCalls.push("review");
      return { verdict: "PASS", findings: [] };
    };
    await new WorkflowRunner(restored, { ...adapters, stateStore: restoredStore }).resume();
    const continued = (await restoredStore.load())!;
    expect(continued.state).toBe("READY_TO_MERGE");
    expect(continued.finalSha).toBeDefined();
    expect(continued.pullRequest).toMatchObject({ number: 1 });
    expect(adapters.harnessCalls).not.toContain("implement");
    expect(adapters.harnessCalls).not.toContain("remediate");
  });
});

describe("git worktree identity", () => {
  const NUL = String.fromCharCode(0);

  async function withPoisonedEnv(env: NodeJS.ProcessEnv, work: () => Promise<void>): Promise<void> {
    const previous = new Map<string, string | undefined>();
    for (const key of Object.keys(env)) {
      previous.set(key, process.env[key]);
      process.env[key] = env[key];
    }
    try {
      await work();
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  it("rejects a forged common-directory pointer", async () => {
    const root = await temporaryRoot();
    const attacker = await createRepo(root, "attacker");
    const victim = await createRepo(root, "victim");
    await writeFile(join(attacker, ".git", "commondir"), join(victim, ".git"), "utf8");
    await expect(resolveRepositoryPaths({
      repositoryPath: attacker,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toBeInstanceOf(InvalidRepositoryPathError);
  });

  it("rejects a repository whose core.worktree points elsewhere", async () => {
    const root = await temporaryRoot();
    const attacker = await createRepo(root, "attacker");
    const victim = await createRepo(root, "victim");
    await git(attacker, ["config", "core.worktree", victim]);
    await expect(resolveRepositoryPaths({
      repositoryPath: attacker,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toBeInstanceOf(InvalidRepositoryPathError);
  });

  it("rejects a non-repository containing only .git/HEAD", async () => {
    const root = await temporaryRoot();
    const fake = join(root, "fake");
    await mkdir(join(fake, ".git"), { recursive: true });
    await writeFile(join(fake, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
    await mkdir(join(fake, "docs"), { recursive: true });
    await writeFile(join(fake, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
    await writeFile(join(fake, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
    await expect(resolveRepositoryPaths({
      repositoryPath: fake,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    })).rejects.toBeInstanceOf(InvalidRepositoryPathError);
  });

  it("accepts a repository with unborn HEAD", async () => {
    const root = await temporaryRoot();
    const repositoryPath = join(root, "unborn");
    await mkdir(join(repositoryPath, "docs"), { recursive: true });
    await git(repositoryPath, ["init", "-b", "main"]);
    await writeFile(join(repositoryPath, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
    await writeFile(join(repositoryPath, "docs", "CHANGELOG.md"), "# Changelog\n", "utf8");
    const resolved = await resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
  });

  it("parses NUL-delimited worktree records exactly", async () => {
    const sha = "a".repeat(40);
    const output = [
      `worktree /tmp/with space`,
      `HEAD ${sha}`,
      "branch refs/heads/feature/x",
      "",
      "worktree /tmp/detached",
      `HEAD ${sha}`,
      "detached",
      ""
    ].join(NUL);
    const records = parseWorktreeListPorcelainZ(output);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ path: "/tmp/with space", head: sha, branch: "feature/x" });
    expect(records[1]).toMatchObject({ path: "/tmp/detached", detached: true, branch: null });
    const newlinePath = `/tmp/with${String.fromCharCode(10)}newline`;
    const newlineRecords = parseWorktreeListPorcelainZ(
      [`worktree ${newlinePath}`, `HEAD ${sha}`, "branch refs/heads/main", ""].join(NUL)
    );
    expect(newlineRecords).toHaveLength(1);
    expect(newlineRecords[0]?.path).toBe(newlinePath);
    expect(() => parseWorktreeListPorcelainZ(`worktree /tmp/x${NUL}mystery field${NUL}`))
      .toThrow(/Unrecognized git worktree list entry/);
    expect(() => parseWorktreeListPorcelainZ(`worktree /tmp/x${NUL}`))
      .toThrow(/Incomplete git worktree list entry/);
  });

  it("parses standard locked and prunable worktree fields", async () => {
    const sha = "b".repeat(40);
    const output = [
      "worktree /tmp/locked-wt",
      `HEAD ${sha}`,
      "branch refs/heads/feature",
      "locked offline disk",
      "",
      // Git emits no HEAD for a bare registration: `worktree <path>` + `bare`.
      "worktree /tmp/bare-locked",
      "bare",
      "locked",
      "",
      "worktree /tmp/stale-wt",
      `HEAD ${sha}`,
      "branch refs/heads/stale",
      "prunable",
      ""
    ].join(String.fromCharCode(0));
    const records = parseWorktreeListPorcelainZ(output);
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({ path: "/tmp/locked-wt", locked: true, prunable: false });
    expect(records[1]).toMatchObject({ path: "/tmp/bare-locked", bare: true, locked: true, prunable: false });
    expect(records[2]).toMatchObject({ path: "/tmp/stale-wt", locked: false, prunable: true });
  });

  it("accepts prunable and bare entries exactly as git emits them", async () => {
    const sha = "c".repeat(40);
    // `prunable` carries a reason in real output, and a bare entry has no HEAD.
    // Both previously threw and, because every issue-worktree validation parses
    // the whole listing, took the entire repository down with them.
    const output = [
      "worktree /tmp/repo.git",
      "bare",
      "",
      "worktree /tmp/gone",
      `HEAD ${sha}`,
      "branch refs/heads/gone",
      "prunable gitdir file points to non-existent location",
      ""
    ].join(String.fromCharCode(0));
    const records = parseWorktreeListPorcelainZ(output);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ path: "/tmp/repo.git", bare: true, head: "" });
    expect(records[1]).toMatchObject({ path: "/tmp/gone", prunable: true, branch: "gone" });
    // A non-bare record still has to carry HEAD.
    expect(() => parseWorktreeListPorcelainZ(`worktree /tmp/x${NUL}branch refs/heads/y${NUL}`))
      .toThrow(/Incomplete git worktree list entry/);
  });

  it("tolerates a locked sibling worktree during validation", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const sibling = join(await realpath(root), "sibling");
    await git(repositoryPath, ["worktree", "add", "-b", "sibling-branch", sibling]);
    await git(repositoryPath, ["worktree", "lock", "--reason", "offline disk", sibling]);
    // A standard `locked <reason>` token previously failed the strict
    // parser and rejected an otherwise valid repository.
    const resolved = await resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
  });

  it("tolerates a stale prunable worktree registration during validation", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const sibling = join(await realpath(root), "sibling");
    await git(repositoryPath, ["worktree", "add", "-b", "sibling-branch", sibling]);
    await rm(sibling, { recursive: true, force: true });
    const resolved = await resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
  });

  it("validates a linked worktree while a stale sibling is registered", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const linked = join(await realpath(root), "linked");
    await git(repositoryPath, ["worktree", "add", "-b", "linked-branch", linked]);
    const stale = join(await realpath(root), "stale");
    await git(repositoryPath, ["worktree", "add", "-b", "stale-branch", stale]);
    await rm(stale, { recursive: true, force: true });
    // A linked worktree is the case that actually parses the whole registration
    // listing, and git annotates the deleted sibling `prunable <reason>`. The
    // strict parser rejected that token and failed every validation closed.
    const resolved = await resolveRepositoryPaths({
      repositoryPath: linked,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    expect(resolved.repositoryRoot).toBe(linked);
    expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
  });

  it("validates a linked worktree of a bare repository", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const mirror = join(await realpath(root), "mirror.git");
    await git(root, ["clone", "--bare", repositoryPath, mirror]);
    const linked = join(await realpath(root), "from-bare");
    await git(mirror, ["worktree", "add", linked, "main"]);
    // The listing here contains the bare registration, which git prints with no
    // HEAD line at all; requiring HEAD on every record rejected the whole repo.
    const resolved = await resolveRepositoryPaths({
      repositoryPath: linked,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    expect(resolved.repositoryRoot).toBe(linked);
    expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
  });

  it("validates identity under hostile environment overrides", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const decoy = await createRepo(root, "decoy");
    const home = join(root, "home");
    await mkdir(home, { recursive: true });
    await writeFile(join(home, ".gitconfig"), `[core]\n\tworktree = ${decoy}\n`, "utf8");
    await withPoisonedEnv({
      HOME: home,
      GIT_DIR: join(decoy, ".git"),
      GIT_WORK_TREE: decoy,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.worktree",
      GIT_CONFIG_VALUE_0: decoy
    }, async () => {
      const resolved = await resolveRepositoryPaths({
        repositoryPath,
        backlogPath: "docs/BACKLOG.md",
        changelogPath: "docs/CHANGELOG.md"
      });
      expect(resolved.backlogRel).toBe(join("docs", "BACKLOG.md"));
      // Execution still targets the validated repository, not the decoy:
      // the decoy is left dirty while the real repository reports clean.
      await writeFile(join(decoy, "dirty.txt"), "decoy\n", "utf8");
      expect(await isRepositoryClean(await pinFor(repositoryPath))).toBe(true);
      expect(await isRepositoryClean(await pinFor(decoy))).toBe(false);
    });
  });

  it("creates worktrees in the validated repository under hostile overrides", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const decoy = await createRepo(root, "decoy");
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const worktreePath = join(await realpath(root), "worktrees", "wt-1");
    await withPoisonedEnv({
      GIT_DIR: join(decoy, ".git"),
      GIT_WORK_TREE: decoy,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.worktree",
      GIT_CONFIG_VALUE_0: decoy
    }, async () => {
      await createIssueWorktree({ pin: await pinFor(repositoryPath), baseBranch: "main", branch: "issue/1-x", worktreePath });
    });
    const listed = (await execFileAsync("git", ["worktree", "list", "--porcelain"], { cwd: repositoryPath })).stdout;
    expect(listed).toContain(worktreePath);
    expect(listed).not.toContain(decoy);
  });

  it("commits land in the validated repository under hostile overrides", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const decoy = await createRepo(root, "decoy");
    const before = (await execFileAsync("git", ["rev-list", "--count", "HEAD"], { cwd: decoy })).stdout.trim();
    await writeFile(join(repositoryPath, "hostile.txt"), "real\n", "utf8");
    await withPoisonedEnv({
      GIT_DIR: join(decoy, ".git"),
      GIT_WORK_TREE: decoy,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.worktree",
      GIT_CONFIG_VALUE_0: decoy
    }, async () => {
      await commitAll(await pinFor(repositoryPath), "hostile env commit");
    });
    const after = (await execFileAsync("git", ["rev-list", "--count", "HEAD"], { cwd: decoy })).stdout.trim();
    expect(after).toBe(before);
    const log = (await execFileAsync("git", ["log", "--oneline", "-1"], { cwd: repositoryPath })).stdout;
    expect(log).toContain("hostile env commit");
  });

  it("reads and commits through the production adapter despite a conflicting local core.worktree", async () => {
    // Admission still rejects a repository whose on-disk identity resolves
    // elsewhere (see "rejects a repository whose core.worktree points
    // elsewhere" above). This test covers the execution adapter instead: a
    // conflicting local `core.worktree` planted in-window after validation
    // must not redirect production reads or writes. The explicit
    // `--git-dir` + `--work-tree` pin binds both selections.
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const victim = await createRepo(root, "victim");
    await git(repositoryPath, ["config", "core.worktree", victim]);
    const victimHead = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: victim })).stdout.trim();
    const victimCount = (await execFileAsync("git", ["rev-list", "--count", "HEAD"], { cwd: victim })).stdout.trim();
    // Read path observes the validated repository, not the dirty victim.
    await writeFile(join(victim, "dirty.txt"), "victim\n", "utf8");
    expect(await isRepositoryClean(await pinFor(repositoryPath))).toBe(true);
    expect(await isRepositoryClean(await pinFor(victim))).toBe(false);
    // Write path: the intended change commits to the validated repository
    // (verified through the pin; unpinned reads would follow the plant).
    await writeFile(join(repositoryPath, "pinned.txt"), "pinned\n", "utf8");
    const sha = await commitAll(await pinFor(repositoryPath), "pinned commit under conflicting core.worktree");
    expect(await headSha(await pinFor(repositoryPath))).toBe(sha);
    // Victim untouched: same HEAD, same commit count, dirty file still only
    // untracked (no staged or committed victim change).
    expect((await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: victim })).stdout.trim()).toBe(victimHead);
    expect((await execFileAsync("git", ["rev-list", "--count", "HEAD"], { cwd: victim })).stdout.trim()).toBe(victimCount);
    expect((await execFileAsync("git", ["status", "--porcelain"], { cwd: victim })).stdout).toBe("?? dirty.txt\n");
  });

  it("observes a linked worktree through the production pin despite a conflicting local core.worktree", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const victim = await createRepo(root, "victim");
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const worktreePath = join(await realpath(root), "worktrees", "wt-linked");
    await createIssueWorktree({ pin: await pinFor(repositoryPath), baseBranch: "main", branch: "issue/1-linked", worktreePath });
    const worktreePin = await linkedPinFor(worktreePath);
    // Plant the conflict in the shared local configuration in-window.
    await git(repositoryPath, ["config", "core.worktree", victim]);
    const victimHead = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: victim })).stdout.trim();
    await writeFile(join(worktreePath, "linked.txt"), "linked\n", "utf8");
    expect(await isRepositoryClean(worktreePin)).toBe(false);
    const linkedSha = await commitAll(worktreePin, "linked worktree pinned commit");
    expect(await headSha(worktreePin)).toBe(linkedSha);
    expect((await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: victim })).stdout.trim()).toBe(victimHead);
    expect(await isRepositoryClean(await pinFor(victim))).toBe(true);
  });

  it("blocks a pre-created worktree symlink before any harness write", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const decoy = await createRepo(root, "decoy");
    const resolved = await resolveRepositoryPaths({
      repositoryPath,
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md"
    });
    const worktreePath = expectedIssueWorktreePath(resolved.repositoryRoot, 1);
    await mkdir(join(worktreePath, ".."), { recursive: true });
    await symlink(decoy, worktreePath);
    const sentinel = join(decoy, "sentinel.txt");
    const config = {
      repository: "example/repository",
      repositoryPath,
      statePath: join(root, "state", "run.json"),
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: [],
      preflight: { requiredEnv: [], commands: [] as string[] },
      modelPolicy: {}
    };
    const adapters = countingAdapters();
    const harness = {
      ...adapters.harness,
      implement: async (cwd: string) => {
        await writeFile(join(cwd, "sentinel.txt"), "redirected\n", "utf8");
        return { status: "COMPLETED" as const, summary: "Did it.", validation: [], risks: [] };
      }
    };
    const github = {
      getIssue: async (issueNumber: number) => ({ number: issueNumber, title: "Fixture", body: "", state: "open" }),
      comment: async () => {},
      latestDecision: async () => null,
      inspectDecision: async () => ({ answer: null, nearMiss: null }),
      getRepositoryOwnerType: async () => "User" as const,
      findOpenPullRequestForIssue: async () => null,
      createPullRequest: async () => ({ number: 1, url: "https://example.test/pulls/1" })
    };
    await new WorkflowRunner(config, { github, harness: harness as never, stateStore: new StateStore(config.statePath) }).runIssue(1);

    const blocked = (await new StateStore(config.statePath).load())!;
    expect(blocked.state).toBe("BLOCKED");
    expect(blocked.blockedReason).toContain("symlink");
    await expect(
      (async () => { try { await readFile(sentinel, "utf8"); return true; } catch { return false; } })()
    ).resolves.toBe(false);
  });

  it("refuses a checkpoint commit after identity metadata changes", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const decoy = await createRepo(root, "decoy");
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const before = (await execFileAsync("git", ["rev-list", "--count", "HEAD"], { cwd: decoy })).stdout.trim();
    const config = {
      repository: "example/repository",
      repositoryPath,
      statePath: join(root, "state", "run.json"),
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: [],
      preflight: { requiredEnv: [], commands: [] as string[] },
      modelPolicy: {}
    };
    const adapters = countingAdapters();
    const harness = {
      ...adapters.harness,
      implement: async (cwd: string) => {
        await writeFile(join(cwd, "implementation.txt"), "implemented\n", "utf8");
        // Retarget Git identity metadata without touching the root inode:
        // a linked worktree ignores repo-local core.worktree, so overwrite
        // the worktree's `.git` pointer at a decoy admin directory instead.
        await writeFile(join(cwd, ".git"), `gitdir: ${join(decoy, ".git")}\n`, "utf8");
        return { status: "COMPLETED" as const, summary: "Did it.", validation: [], risks: [] };
      }
    };
    const github = {
      getIssue: async (issueNumber: number) => ({ number: issueNumber, title: "Fixture", body: "", state: "open" }),
      comment: async () => {},
      latestDecision: async () => null,
      inspectDecision: async () => ({ answer: null, nearMiss: null }),
      getRepositoryOwnerType: async () => "User" as const,
      findOpenPullRequestForIssue: async () => null,
      createPullRequest: async () => ({ number: 1, url: "https://example.test/pulls/1" })
    };
    await new WorkflowRunner(config, { github, harness: harness as never, stateStore: new StateStore(config.statePath) }).runIssue(1);

    const blocked = (await new StateStore(config.statePath).load())!;
    expect(blocked.state).toBe("BLOCKED");
    expect(blocked.blockedReason).toContain("identity check failed");
    const after = (await execFileAsync("git", ["rev-list", "--count", "HEAD"], { cwd: decoy })).stdout.trim();
    expect(after).toBe(before);
  });
});

describe("worktree creation boundaries", () => {
  function creationConfig(root: string, repositoryPath: string): OrchestratorConfig {
    return {
      repository: "example/repository",
      repositoryPath,
      statePath: join(root, "state", "run.json"),
      backlogPath: "docs/BACKLOG.md",
      changelogPath: "docs/CHANGELOG.md",
      baseBranch: "main",
      maxReviewCycles: 2,
      maxVerificationRemediations: 1,
      validation: [],
      preflight: { requiredEnv: [], commands: [] },
      modelPolicy: {}
    };
  }

  it("rejects creation under a symlinked parent before any fetch or checkout", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    // No origin is configured on purpose: a fetch-first implementation would
    // fail with a fetch error, so the symlink error proves ordering.
    const canonical = await realpath(repositoryPath);
    const victim = join(root, "victim-tree");
    await mkdir(victim, { recursive: true });
    const expected = expectedIssueWorktreePath(canonical, 1);
    await symlink(victim, dirname(expected));
    await expect(createIssueWorktree({
      pin: await pinFor(repositoryPath),
      baseBranch: "main",
      branch: "issue/1-fixture",
      worktreePath: expected
    })).rejects.toThrow(/symlink/);
    // No checkout side effects: victim empty, no branch, no registration.
    expect(await readdir(victim)).toEqual([]);
    expect((await execFileAsync("git", ["branch", "--list", "issue/*"], { cwd: repositoryPath })).stdout.trim()).toBe("");
    expect((await execFileAsync("git", ["worktree", "list", "--porcelain"], { cwd: repositoryPath })).stdout).not.toContain(expected);
  });

  it("fails the run locally with zero GitHub mutations when the destination parent is a symlink", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const canonical = await realpath(repositoryPath);
    const victim = join(root, "victim-tree");
    await mkdir(victim, { recursive: true });
    const expected = expectedIssueWorktreePath(canonical, 1);
    await symlink(victim, dirname(expected));
    const adapters = countingAdapters();
    const pullRequests: string[] = [];
    const github: GitHubPort = {
      ...adapters.github,
      createPullRequest: async () => {
        pullRequests.push("createPullRequest");
        return { number: 1, url: "https://example.test/pulls/1" };
      }
    };
    const config = creationConfig(root, repositoryPath);
    const stateStore = new StateStore(config.statePath);
    await expect(new WorkflowRunner(config, { ...adapters, github, stateStore }).runIssue(1))
      .rejects.toBeInstanceOf(InvalidRepositoryPathError);
    // getIssue is a read; no mutation may occur: no comments, no PRs, and no
    // write-capable harness stage (plan is read-only and precedes creation).
    expect(adapters.fetchedIssues).toEqual([1]);
    expect(adapters.comments).toEqual([]);
    expect(pullRequests).toEqual([]);
    expect(adapters.harnessCalls).toEqual(["plan"]);
    // No outside files, no branch, no registration.
    expect(await readdir(victim)).toEqual([]);
    expect((await execFileAsync("git", ["branch", "--list", "issue/*"], { cwd: repositoryPath })).stdout.trim()).toBe("");
    expect((await execFileAsync("git", ["worktree", "list", "--porcelain"], { cwd: repositoryPath })).stdout).not.toContain(expected);
    // Planning progress is preserved for resume after the owner removes the link.
    const saved = await stateStore.load();
    expect(saved?.plan?.status).toBe("READY");
    expect(saved?.state).toBe("PLANNING");
    expect(saved?.blockedReason).toBeUndefined();
  });

  it("rolls back registration, branch and directory for a created-but-invalid worktree", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const pin = await pinFor(repositoryPath);
    const worktreePath = join(await realpath(root), "worktrees", "wt-rollback");
    await createIssueWorktree({ pin, baseBranch: "main", branch: "issue/9-rollback", worktreePath });
    expect((await execFileAsync("git", ["worktree", "list", "--porcelain"], { cwd: repositoryPath })).stdout).toContain(worktreePath);
    await removeCreatedWorktree({ pin, branch: "issue/9-rollback", worktreePath });
    expect((await execFileAsync("git", ["worktree", "list", "--porcelain"], { cwd: repositoryPath })).stdout).not.toContain(worktreePath);
    expect((await execFileAsync("git", ["branch", "--list", "issue/9-rollback"], { cwd: repositoryPath })).stdout.trim()).toBe("");
    await expect(lstat(worktreePath)).rejects.toThrow();
  });
});
