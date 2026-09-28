import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { runBoundedCommand } from "../src/command-runner.js";
import { executionChildEnv, executionGitEnv, type GitPin } from "../src/git-env.js";
import { commitAll, createIssueWorktree, headSha, workingTreeFiles } from "../src/git.js";
import { CodexCliHarness } from "../src/harness.js";

const execFileAsync = promisify(execFile);
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dev-orchestrator-git-env-"));
  temporaryDirectories.push(root);
  return root;
}

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync("git", args, { cwd });
}

async function createRepo(root: string, name = "repo"): Promise<string> {
  const repositoryPath = join(root, name);
  await mkdir(join(repositoryPath, "docs"), { recursive: true });
  await git(repositoryPath, ["init", "-b", "main"]);
  await git(repositoryPath, ["config", "user.email", "git-env@example.test"]);
  await git(repositoryPath, ["config", "user.name", "Git Env Test"]);
  await writeFile(join(repositoryPath, "docs", "BACKLOG.md"), "# Backlog\n", "utf8");
  await git(repositoryPath, ["add", "-A"]);
  await git(repositoryPath, ["commit", "-m", "fixture"]);
  return repositoryPath;
}

/** Validation-equivalent pin for a main-checkout fixture, read before any swap. */
async function pinFor(repositoryPath: string): Promise<GitPin> {
  const root = await realpath(repositoryPath);
  return { worktree: root, gitDir: join(root, ".git") };
}

/** Poison repository-selection overrides on the parent env; restore in `finally`. */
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

const LIMITS = { timeoutMs: 30_000, maxOutputBytes: 64 * 1024 };
const SENTINEL_KEY = "DEV_ORCHESTRATOR_ENV_SENTINEL";
const CREDENTIAL_KEYS = [
  "GITHUB_TOKEN", "GH_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_ENTERPRISE_TOKEN",
  "NPM_TOKEN", "NODE_AUTH_TOKEN", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN", "AWS_SECURITY_TOKEN", "AZURE_CLIENT_SECRET", "GOOGLE_API_KEY"
];
const syntheticCredentials = Object.fromEntries(CREDENTIAL_KEYS.map((key) => [key, `fixture-${key}`]));

describe("execution environment scrub contract", () => {
  it("removes exactly the repository-selection overrides and retains operator configuration", async () => {
    await withPoisonedEnv(
      {
        GIT_DIR: "/tmp/poison/.git",
        GIT_WORK_TREE: "/tmp/poison",
        GIT_INDEX_FILE: "/tmp/poison-index",
        GIT_PREFIX: "poison/",
        GIT_NAMESPACE: "poison",
        GIT_COMMON_DIR: "/tmp/poison-common",
        GIT_OBJECT_DIRECTORY: "/tmp/poison-objects",
        GIT_ALTERNATE_OBJECT_DIRECTORIES: "/tmp/poison-alt",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_PARAMETERS: "'core.worktree=/tmp/poison'",
        GIT_QUARANTINE_PATH: "/tmp/poison-quarantine",
        GIT_CONFIG_KEY_0: "core.worktree",
        GIT_CONFIG_VALUE_0: "/tmp/poison",
        GIT_CONFIG_GLOBAL: "/tmp/retained-global",
        [SENTINEL_KEY]: "retained"
      },
      async () => {
        const scrubbed = executionGitEnv();
        for (const key of [
          "GIT_DIR",
          "GIT_WORK_TREE",
          "GIT_INDEX_FILE",
          "GIT_PREFIX",
          "GIT_NAMESPACE",
          "GIT_COMMON_DIR",
          "GIT_OBJECT_DIRECTORY",
          "GIT_ALTERNATE_OBJECT_DIRECTORIES",
          "GIT_CONFIG_COUNT",
          "GIT_CONFIG_PARAMETERS",
          "GIT_QUARANTINE_PATH",
          "GIT_CONFIG_KEY_0",
          "GIT_CONFIG_VALUE_0"
        ]) {
          expect(scrubbed[key], key).toBeUndefined();
        }
        // Retained by contract: identity/transport-adjacent configuration and
        // unrelated operator environment survive scrubbing.
        expect(scrubbed[SENTINEL_KEY]).toBe("retained");
        expect(scrubbed["GIT_CONFIG_GLOBAL"]).toBe("/tmp/retained-global");
      }
    );
  });

  it("withholds credential variables only from the child profile without mutating the parent or Git profile", async () => {
    await withPoisonedEnv({ ...syntheticCredentials, GIT_DIR: "/tmp/poison/.git", GIT_CONFIG_GLOBAL: "/tmp/retained-global", [SENTINEL_KEY]: "retained" }, async () => {
      const child = executionChildEnv();
      for (const key of CREDENTIAL_KEYS) {
        expect(child[key], key).toBeUndefined();
        expect(process.env[key], key).toBe(`fixture-${key}`);
      }
      expect(child.GIT_DIR).toBeUndefined();
      expect(child.GIT_CONFIG_GLOBAL).toBe("/tmp/retained-global");
      expect(child[SENTINEL_KEY]).toBe("retained");
      expect(executionGitEnv().GITHUB_TOKEN).toBe("fixture-GITHUB_TOKEN");
    });
  });

  it("verification child cannot observe any denylisted credential", async () => {
    const root = await temporaryRoot();
    const script = [
      "const assert = require('node:assert/strict');",
      `for (const key of ${JSON.stringify(CREDENTIAL_KEYS)}) assert.equal(process.env[key], undefined, key + ' leaked');`,
      "assert.equal(process.env.GIT_DIR, undefined);",
      "assert.equal(process.env.GIT_CONFIG_KEY_0, undefined);",
      "assert.equal(process.env.GIT_AUTHOR_NAME, 'Fixture Author');",
      "assert.equal(process.env.GIT_SSH_COMMAND, 'ssh -F /dev/null');",
      "assert.equal(process.env.GIT_CONFIG_GLOBAL, '/tmp/retained-global');",
      `assert.equal(process.env[${JSON.stringify(SENTINEL_KEY)}], 'retained');`,
      "console.log('credentials-withheld');"
    ].join("\n");
    await withPoisonedEnv({
      ...syntheticCredentials,
      GIT_DIR: "/tmp/poison/.git",
      GIT_CONFIG_KEY_0: "core.worktree",
      GIT_AUTHOR_NAME: "Fixture Author",
      GIT_SSH_COMMAND: "ssh -F /dev/null",
      GIT_CONFIG_GLOBAL: "/tmp/retained-global",
      [SENTINEL_KEY]: "retained"
    }, async () => {
      const result = await runBoundedCommand([process.execPath, "-e", script], root, LIMITS);
      expect(result.passed).toBe(true);
      expect(result.output).toContain("credentials-withheld");
    });
  });

  it("bounded commands execute successfully without inheriting repository-selection overrides", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const victim = await createRepo(root, "victim");
    // Canonicalize: child processes report the resolved cwd (/private/var
    // on macOS) while the fixture path may use the /var alias.
    const canonicalRepo = await realpath(repositoryPath);
    const script = [
      "const assert = require('node:assert/strict');",
      "assert.equal(process.env.GIT_DIR, undefined, 'GIT_DIR leaked');",
      "assert.equal(process.env.GIT_WORK_TREE, undefined, 'GIT_WORK_TREE leaked');",
      "assert.equal(process.env.GIT_CONFIG_COUNT, undefined, 'GIT_CONFIG_COUNT leaked');",
      "assert.equal(process.env.GIT_CONFIG_KEY_0, undefined, 'GIT_CONFIG_KEY_0 leaked');",
      `assert.equal(process.env[${JSON.stringify(SENTINEL_KEY)}], 'retained', 'sentinel lost');`,
      `assert.equal(process.cwd(), ${JSON.stringify(canonicalRepo)}, 'wrong cwd');`,
      "console.log('scrub-ok');"
    ].join("\n");
    await withPoisonedEnv(
      {
        GIT_DIR: join(victim, ".git"),
        GIT_WORK_TREE: victim,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "core.worktree",
        GIT_CONFIG_VALUE_0: victim,
        [SENTINEL_KEY]: "retained"
      },
      async () => {
        // Successful exit is the assertion: a spawn failure or an assertion
        // failure exits nonzero, so empty output alone cannot hide breakage.
        const result = await runBoundedCommand([process.execPath, "-e", script], repositoryPath, LIMITS);
        expect(result.passed).toBe(true);
        expect(result.output).toContain("scrub-ok");
      }
    );
  });

  it("descendant Git in a bounded command observes the validated worktree under poisoned overrides", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const victim = await createRepo(root, "victim");
    await withPoisonedEnv(
      {
        GIT_DIR: join(victim, ".git"),
        GIT_WORK_TREE: victim,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "core.worktree",
        GIT_CONFIG_VALUE_0: victim
      },
      async () => {
        const result = await runBoundedCommand(["git", "rev-parse", "--show-toplevel"], repositoryPath, LIMITS);
        expect(result.passed).toBe(true);
        expect(result.output.trim()).toBe(await realpath(repositoryPath));
      }
    );
  });

  it("CodexCliHarness spawns without repository-selection overrides through the real harness path", async () => {
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const victim = await createRepo(root, "victim");
    const bin = join(root, "bin");
    await mkdir(bin, { recursive: true });
    const captureFile = join(root, "codex-env.json");
    // Fake `codex` executable: captures only selected environment keys and
    // working directory, then satisfies the structured-output contract with
    // a valid plan document so the harness completes successfully.
    const fakeCodex = [
      "#!/usr/bin/env node",
      "const fs = require('node:fs');",
      "const args = process.argv.slice(2);",
      "const out = args[args.indexOf('--output-last-message') + 1];",
      "if (!out) { console.error('missing --output-last-message'); process.exit(2); }",
      `const keys = ${JSON.stringify([...CREDENTIAL_KEYS, "GIT_DIR", "GIT_WORK_TREE", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", SENTINEL_KEY, "GIT_AUTHOR_NAME", "GIT_SSH_COMMAND"])};`,
      "fs.writeFileSync(process.env.FAKE_CODEX_CAPTURE, JSON.stringify({ env: Object.fromEntries(keys.map(key => [key, process.env[key] ?? null])), cwd: process.cwd() }));",
      "fs.writeFileSync(out, JSON.stringify({ status: 'READY', plan: ['Fixture plan.'], affectedAreas: ['fixture'], risks: [], verificationPlan: [] }));"
    ].join("\n");
    const fakePath = join(bin, "codex");
    await writeFile(fakePath, fakeCodex, "utf8");
    await chmod(fakePath, 0o755);
    const previousPath = process.env.PATH;
    const previousCapture = process.env["FAKE_CODEX_CAPTURE"];
    process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
    process.env.FAKE_CODEX_CAPTURE = captureFile;
    try {
      await withPoisonedEnv(
        {
          GIT_DIR: join(victim, ".git"),
          GIT_WORK_TREE: victim,
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "core.worktree",
          GIT_CONFIG_VALUE_0: victim,
          ...syntheticCredentials,
          GIT_AUTHOR_NAME: "Fixture Author",
          GIT_SSH_COMMAND: "ssh -F /dev/null",
          [SENTINEL_KEY]: "retained"
        },
        async () => {
          const result = await new CodexCliHarness().plan(repositoryPath, "fixture prompt", {
            budgetClass: "economy",
            reasoningEffort: "low"
          });
          expect(result.status).toBe("READY");
        }
      );
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      if (previousCapture === undefined) delete process.env["FAKE_CODEX_CAPTURE"];
      else process.env.FAKE_CODEX_CAPTURE = previousCapture;
    }
    const captured = JSON.parse(await readFile(captureFile, "utf8")) as { env: NodeJS.ProcessEnv; cwd: string };
    expect(captured.cwd).toBe(await realpath(repositoryPath));
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) {
      expect(captured.env[key], key).toBeNull();
    }
    for (const key of CREDENTIAL_KEYS) expect(captured.env[key], key).toBeNull();
    expect(captured.env[SENTINEL_KEY]).toBe("retained");
    expect(captured.env.GIT_AUTHOR_NAME).toBe("Fixture Author");
    expect(captured.env.GIT_SSH_COMMAND).toBe("ssh -F /dev/null");
  });

  it("bound reads and commits ignore a swapped .git pointer file", async () => {
    // `--work-tree` alone leaves git-dir discovery to the mutable `.git`
    // pointer; the dual pin must hold reads and writes on the validated
    // admin dir after an in-window repoint at a victim repository.
    // (Dir-to-file marker replacement is a shape change: that channel is
    // closed by identity re-validation, which the runner re-proves before
    // every commit and push — the pin covers redirections that preserve the
    // validated marker shape, including env/config overrides.)
    const root = await temporaryRoot();
    const repositoryPath = await createRepo(root);
    const victim = await createRepo(root, "victim");
    const bare = join(root, "origin.git");
    await git(root, ["init", "--bare", bare]);
    await git(repositoryPath, ["remote", "add", "origin", bare]);
    await git(repositoryPath, ["push", "-u", "origin", "main"]);
    const worktreePath = join(await realpath(root), "worktrees", "wt-pin");
    await createIssueWorktree({ pin: await pinFor(repositoryPath), baseBranch: "main", branch: "issue/7-pin", worktreePath });
    // Validation-time pin: the worktree's real admin dir (a directory).
    const adminDir = (await execFileAsync("git", ["rev-parse", "--absolute-git-dir"], { cwd: worktreePath })).stdout.trim();
    const pin: GitPin = { worktree: await realpath(worktreePath), gitDir: adminDir };
    const victimHead = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: victim })).stdout.trim();
    const victimCount = (await execFileAsync("git", ["rev-list", "--count", "HEAD"], { cwd: victim })).stdout.trim();
    // In-window swap preserving the file shape: repoint at the victim.
    await writeFile(join(worktreePath, ".git"), `gitdir: ${join(victim, ".git")}\n`, "utf8");
    // Control: unpinned git follows the swap (the test is not vacuous).
    expect((await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: worktreePath })).stdout.trim()).toBe(victimHead);
    // Bound reads still observe the validated worktree: our change is
    // visible, victim files are not.
    await writeFile(join(worktreePath, "pinned.txt"), "pinned\n", "utf8");
    await writeFile(join(victim, "dirty.txt"), "victim\n", "utf8");
    const files = await workingTreeFiles(pin);
    expect(files).toContain("pinned.txt");
    expect(files).not.toContain("dirty.txt");
    // Bound writes land in the validated admin dir: the issue branch in the
    // real repository advances to the new commit.
    const sha = await commitAll(pin, "pinned commit under swapped pointer");
    expect(await headSha(pin)).toBe(sha);
    expect((await execFileAsync("git", ["rev-parse", "issue/7-pin"], { cwd: repositoryPath })).stdout.trim()).toBe(sha);
    // Victim untouched: same HEAD, same commit count.
    expect((await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: victim })).stdout.trim()).toBe(victimHead);
    expect((await execFileAsync("git", ["rev-list", "--count", "HEAD"], { cwd: victim })).stdout.trim()).toBe(victimCount);
  });
});
