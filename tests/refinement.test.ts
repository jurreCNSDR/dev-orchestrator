import { describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../src/process.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/process.js")>();
  return {
    ...original,
    runProcess: vi.fn(async (...runArgs: Parameters<typeof original.runProcess>) => {
      const [command, args, options] = runArgs;
      // Git identity discovery must run for real; only the harness invocation
      // is stubbed out.
      if (command === "git") return original.runProcess(command, args, options);
      const outputPath = args[args.indexOf("--output-last-message") + 1];
      if (!outputPath) throw new Error("refinement mock cannot determine harness output path");
      await writeFile(outputPath, JSON.stringify({
        status: "READY",
        proposedBody: body,
        questions: [],
        evidence: ["Read AGENTS.md"]
      }), "utf8");
    })
  };
});
import { REFINEMENT_PREVIEW_MAX_BYTES, refineIssue, renderBodyPreview } from "../src/refinement.js";
import { validateRefinementResult } from "../src/harness.js";
import type { GitHubIssue, GitHubPort } from "../src/github.js";
import type { CodingHarness } from "../src/harness.js";
import type { OrchestratorConfig } from "../src/config.js";
import type { RefinementResult } from "../src/types.js";
import { CodexCliHarness } from "../src/harness.js";
import { findWorkflowPolicyWeakenings } from "../src/workflow-requirements.js";
import { utf8Bytes } from "../src/payloads.js";

const body = `# Phase
v0.0.1

# Goal
Make the issue ready.

# Why now
The workflow needs it.

# Relevant repo docs
- AGENTS.md

# Acceptance criteria
- The behavior is covered.

# Out of scope
- Unrelated work.

# Dependencies / blocked by
- None.

# Risk
Low.

# Verification requirements
- Run tests.

# Workflow requirements
- Fresh independent review.
`;

const config = {
  repository: "owner/repo",
  repositoryPath: ".",
  // Local workflow state must resolve outside the target repository
  // (issue #32); refinement never writes state, but the shared path
  // validation judges the active configuration.
  statePath: join(tmpdir(), "dev-orchestrator-refinement-state", "run.json"),
  backlogPath: "docs/BACKLOG.md",
  changelogPath: "docs/CHANGELOG.md",
  baseBranch: "main",
  maxReviewCycles: 2,
  maxVerificationRemediations: 1,
  validation: [],
  preflight: { requiredEnv: [], commands: [] },
  modelPolicy: {}
} satisfies OrchestratorConfig;

class FakeGitHub implements GitHubPort {
  readonly issue: GitHubIssue = { number: 42, title: "Original title", body: "rough body", state: "open" };
  updates: Array<{ number: number; body: string }> = [];
  bodiesOnFetch: string[] = [];

  async getIssue(): Promise<GitHubIssue> {
    const body = this.bodiesOnFetch.shift() ?? this.issue.body;
    return { ...this.issue, body };
  }
  async updateIssue(number: number, input: { body: string }): Promise<void> {
    this.updates.push({ number, body: input.body });
  }
  async comment(): Promise<void> {}
  async latestDecision(): Promise<string | null> { return null; }
  async inspectDecision(): Promise<{ answer: null; nearMiss: null }> { return { answer: null, nearMiss: null }; }
  async getRepositoryOwnerType(): Promise<"User"> { return "User"; }
  async findOpenPullRequestForIssue(): Promise<null> { return null; }
  async createPullRequest(): Promise<{ number: number; url: string }> {
    throw new Error("not used");
  }
}

class FakeHarness implements CodingHarness {
  constructor(private readonly result: RefinementResult) {}
  async refine(): Promise<RefinementResult> { return this.result; }
  async plan(): Promise<never> { throw new Error("not used"); }
  async implement(): Promise<never> { throw new Error("not used"); }
  async review(): Promise<never> { throw new Error("not used"); }
  async remediate(): Promise<never> { throw new Error("not used"); }
  async verify(): Promise<never> { throw new Error("not used"); }
}

describe("issue refinement", () => {
  it("updates only the body after explicit approval", async () => {
    const github = new FakeGitHub();
    const repositoryFileBefore = await readFile("README.md");
    const result = await refineIssue(config, 42, {
      github,
      harness: new FakeHarness({ status: "READY", proposedBody: body, questions: [], evidence: ["Read AGENTS.md"] }),
      confirm: async () => true,
      write: () => undefined
    });

    expect(result.applied).toBe(true);
    expect(github.updates).toEqual([{ number: 42, body }]);
    expect(github.issue.title).toBe("Original title");
    expect(await readFile("README.md")).toEqual(repositoryFileBefore);
  });

  it("aborts when the issue body changed after confirmation", async () => {
    const github = new FakeGitHub();
    github.bodiesOnFetch = ["rough body", "owner changed body"];
    const result = await refineIssue(config, 42, {
      github,
      harness: new FakeHarness({ status: "READY", proposedBody: body, questions: [], evidence: [] }),
      confirm: async () => true,
      write: () => undefined
    });

    expect(result.applied).toBe(false);
    expect(github.updates).toHaveLength(0);
    expect(result.issue.body).toBe("owner changed body");
  });

  it("does not mutate on decline or unresolved refinement", async () => {
    const declinedGithub = new FakeGitHub();
    const declined = await refineIssue(config, 42, {
      github: declinedGithub,
      harness: new FakeHarness({ status: "READY", proposedBody: body, questions: [], evidence: [] }),
      confirm: async () => false,
      write: () => undefined
    });
    expect(declined.applied).toBe(false);
    expect(declinedGithub.updates).toHaveLength(0);

    const unresolvedGithub = new FakeGitHub();
    const unresolved = await refineIssue(config, 42, {
      github: unresolvedGithub,
      harness: new FakeHarness({
        status: "NEEDS_OWNER",
        proposedBody: body,
        questions: [{ question: "Which option?", recommendation: "Use A." }],
        evidence: ["The repository leaves this open."]
      }),
      confirm: async () => { throw new Error("must not prompt"); },
      write: () => undefined
    });
    expect(unresolved.applied).toBe(false);
    expect(unresolvedGithub.updates).toHaveLength(0);
  });

  it("rejects malformed proposed bodies before preview", () => {
    expect(() => validateRefinementResult({
      status: "READY",
      proposedBody: "# Goal\nIncomplete",
      questions: [],
      evidence: []
    })).toThrow("missing required section");
  });

  it("rejects a proposed reduction of explicit workflow requirements before preview", async () => {
    const github = new FakeGitHub();
    const originalBody = body.replace(
      "# Workflow requirements\n- Fresh independent review.",
      "## Workflow requirements\n- Fresh independent review: Yes\n- Owner merge required: Yes"
    );
    github.issue.body = originalBody;
    const weakenedBody = body.replace(
      "# Workflow requirements\n- Fresh independent review.",
      "## Workflow requirements\n- Fresh independent review: No\n- Owner merge required: No"
    );

    await expect(refineIssue(config, 42, {
      github,
      harness: new FakeHarness({ status: "READY", proposedBody: weakenedBody, questions: [], evidence: [] }),
      confirm: async () => { throw new Error("must not prompt"); },
      write: () => undefined
    })).rejects.toThrow("weakens explicit workflow requirements");
    expect(github.updates).toHaveLength(0);
    expect(findWorkflowPolicyWeakenings(originalBody, weakenedBody)).toEqual([
      "freshIndependentReview",
      "ownerMergeRequired"
    ]);
  });

  it("shows split recommendations without allowing mutation", async () => {
    const github = new FakeGitHub();
    const output: string[] = [];
    const result = await refineIssue(config, 42, {
      github,
      harness: new FakeHarness({
        status: "SPLIT_RECOMMENDED",
        proposedBody: body,
        questions: [],
        evidence: ["Two independently valuable outcomes were found."],
        splitRecommendation: {
          rationale: "Separate the prerequisite from the feature.",
          proposedSlices: ["Prerequisite", "Feature"],
          prerequisites: ["Prerequisite"]
        }
      }),
      confirm: async () => { throw new Error("must not prompt"); },
      write: (line) => output.push(line)
    });

    expect(result.applied).toBe(false);
    expect(github.updates).toHaveLength(0);
    expect(output.join("\n")).toContain("Separate the prerequisite from the feature.");
  });

  it("invokes the real Codex refinement operation with read-only sandbox access", async () => {
    const harness = new CodexCliHarness();
    const result = await harness.refine("/tmp/target", "refine", {
      budgetClass: "balanced",
      model: "test-model",
      reasoningEffort: "medium"
    });

    const { runProcess: execa } = await import("../src/process.js");
    expect(execa).toHaveBeenCalledWith(
      "codex",
      expect.arrayContaining(["exec", "--sandbox", "read-only"]),
      expect.objectContaining({ cwd: "/tmp/target" })
    );
    expect(result.status).toBe("READY");
  });

  it("rejects invalid repository paths before any adapter runs", async () => {
    let fetched = 0;
    const github = new FakeGitHub();
    const getIssue = github.getIssue.bind(github);
    github.getIssue = async () => {
      fetched += 1;
      return getIssue();
    };
    await expect(refineIssue({ ...config, repositoryPath: "no-such-repository" }, 42, {
      github,
      harness: new FakeHarness({ status: "READY", proposedBody: body, questions: [], evidence: [] }),
      write: () => undefined
    })).rejects.toThrow(/does not exist/);
    expect(fetched).toBe(0);
  });

  it("prints the normalized path summary for direct callers", async () => {
    const lines: string[] = [];
    const github = new FakeGitHub();
    await refineIssue(config, 42, {
      github,
      harness: new FakeHarness({ status: "READY", proposedBody: body, questions: [], evidence: [] }),
      confirm: async () => false,
      write: (line: string) => { lines.push(line); }
    });
    expect(lines.some((line) => line.includes("Resolved repository paths:"))).toBe(true);
  });
});

describe("renderBodyPreview", () => {
  const unchanged = [
    "## Goal",
    "",
    "Make the issue ready.",
    "",
    "## Risk",
    "",
    "Low.",
  ].join("\n");

  it("renders an unchanged body as context only", () => {
    const first = renderBodyPreview(unchanged, unchanged);
    const second = renderBodyPreview(unchanged, unchanged);
    expect(first).toBe(second);
    expect(first).toContain("--- current issue body");
    expect(first).toContain("+++ proposed issue body");
    const contentLines = first.split("\n").slice(2);
    expect(contentLines.length).toBeGreaterThan(0);
    for (const line of contentLines) expect(line.startsWith("  ")).toBe(true);
  });

  it("shows a single-section edit with its heading", () => {
    const before = ["## Goal", "", "Make the issue ready.", "", "## Risk", "", "Low."].join("\n");
    const after = ["## Goal", "", "Make the issue shippable.", "", "## Risk", "", "Low."].join("\n");
    const preview = renderBodyPreview(before, after);
    expect(preview).toContain("- Make the issue ready.");
    expect(preview).toContain("+ Make the issue shippable.");
    expect(preview).toContain("@@ ## Goal @@");
    expect(preview).not.toContain("payload truncated by dev-orchestrator");
    expect(renderBodyPreview(before, after)).toBe(preview);
  });

  it("shows an added section", () => {
    const before = ["## Goal", "", "Make the issue ready."].join("\n");
    const after = ["## Goal", "", "Make the issue ready.", "", "## Risk", "", "Low."].join("\n");
    const preview = renderBodyPreview(before, after);
    expect(preview).toContain("+ ## Risk");
    expect(preview).toContain("+ Low.");
    expect(preview).toContain("@@");
  });

  it("shows a removed section", () => {
    const before = ["## Goal", "", "Make the issue ready.", "", "## Risk", "", "Low."].join("\n");
    const after = ["## Goal", "", "Make the issue ready."].join("\n");
    const preview = renderBodyPreview(before, after);
    expect(preview).toContain("- ## Risk");
    expect(preview).toContain("- Low.");
    expect(preview).toContain("@@");
  });

  it("bounds an oversized body with an explicit marker", () => {
    const before = Array.from({ length: 3000 }, (_, index) => `Before line ${index} with padding text`).join("\n");
    const after = Array.from({ length: 3000 }, (_, index) => `After line ${index} with padding text`).join("\n");
    const preview = renderBodyPreview(before, after, 1024);
    expect(utf8Bytes(preview)).toBeLessThanOrEqual(1024);
    expect(preview).toContain("payload truncated by dev-orchestrator");
    expect(renderBodyPreview(before, after, 1024)).toBe(preview);
  });

  it("uses a 16 KiB default preview budget", () => {
    expect(REFINEMENT_PREVIEW_MAX_BYTES).toBe(16_384);
  });
});
