import { WorkflowRunner } from "../../src/runner.js";
import { currentExecution } from "../../src/execution-scope.js";
import { runProcess } from "../../src/process.js";
import { join } from "node:path";
import { headSha } from "../../src/git.js";
import { CodexCliHarness } from "../../src/harness.js";
import type { GitHubPort } from "../../src/github.js";
import type { OrchestratorConfig } from "../../src/config.js";

const [root, mode, behavior = "hold"] = process.argv.slice(2);
if (behavior === "git" || behavior === "harness") process.env.PATH = `${root}/bin:${process.env.PATH}`;
const config: OrchestratorConfig = {
  repository: "owner/repo", repositoryPath: root!, statePath: `${root}-state/run.json`, backlogPath: "BACKLOG.md", changelogPath: "CHANGELOG.md", baseBranch: "main",
  maxReviewCycles: 0, maxVerificationRemediations: 0, validation: [], preflight: { commands: [], requiredEnv: [] }, modelPolicy: {}
};
const unexpected = async () => { process.send?.("MUTATION"); throw new Error("Unexpected mutation"); };
const github: GitHubPort = {
  async getIssue() {
    process.send?.("ADMITTED");
    if (behavior === "process") {
      await runProcess(process.execPath, ["-e", "process.on('SIGTERM',()=>{});console.log('CHILD_READY');setInterval(()=>{},1000)"], { cwd: root!, stdio: "inherit" });
    } else if (behavior === "git") {
      await headSha({ worktree: root!, gitDir: join(root!, ".git") });
    } else if (behavior === "harness") {
      await new CodexCliHarness().plan(root!, "fixture", { budgetClass: "balanced", reasoningEffort: "medium" });
    } else if (behavior === "uncertain") {
      currentExecution()!.terminationConfirmed = false;
    } else {
      await new Promise<void>((resolve) => {
        process.once("message", () => resolve());
        currentExecution()?.controller.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
    throw new Error("fixture finished");
  },
  comment: unexpected, createPullRequest: unexpected, latestDecision: async () => null, inspectDecision: async () => ({ answer: null, nearMiss: null }), getRepositoryOwnerType: async () => "User" as const, findOpenPullRequestForIssue: async () => null
};
try {
  const runner = new WorkflowRunner(config, { github });
  if (mode === "backlog") await runner.runNext();
  else if (mode === "resume") await runner.resume();
  else await runner.runIssue(1);
} catch (error) {
  process.send?.(error instanceof Error ? error.message : String(error));
} finally {
  process.disconnect?.();
}
