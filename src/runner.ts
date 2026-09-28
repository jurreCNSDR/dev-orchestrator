import { access } from "node:fs/promises";
import { join } from "node:path";
import { ExecutionScope, assertRunning, assertSupportedPlatform, guardOperations, interruptibleSleep as sleep, withinExecution, RunCancelledError } from "./execution-scope.js";
import type { OrchestratorConfig } from "./config.js";
import { resolveDecisionOwner } from "./config.js";
import { getNextBacklogItem } from "./backlog.js";
import { GitHubClient, GitHubRequestError, GitHubTruncatedError, DEFAULT_GITHUB_LIMITS, formatDecisionNearMiss, type DecisionNearMiss, type GitHubIssue, type GitHubPort } from "./github.js";
import { CodexCliHarness, type CodingHarness, DEFAULT_HARNESS_TIMEOUT_MS } from "./harness.js";
import { StateStore, STATE_LIMITS } from "./state.js";
import {
  CHANGED_FILES_MAX_BYTES,
  createIssueWorktree,
  diffAgainstBase,
  GitChangedFilesOverflowError,
  GitDiffOverflowError,
  MissingWorktreeBacklogRowError,
  productionGitOperations,
  removeCreatedWorktree,
  type GitOperations
} from "./git.js";
import type { GitPin } from "./git-env.js";
import { runVerification } from "./verify.js";
import { InvalidRepositoryPathError, formatResolvedPaths, assertWorktreeRecordBounds, normalizeConfigPaths, resolvedPathMismatch, type ResolvedRepositoryPaths, type WorktreeBinding } from "./paths.js";
import { assertIssueWorktree, expectedIssueWorktreePath, type ValidatedWorktree } from "./git-identity.js";

/** Repository-selection pin for the configured base repository. */
function basePin(resolved: ResolvedRepositoryPaths): GitPin {
  return { worktree: resolved.repositoryRoot, gitDir: resolved.gitDir };
}

/** Repository-selection pin from a fresh worktree validation. */
function worktreePin(validated: ValidatedWorktree): GitPin {
  return { worktree: validated.canonicalWorktree, gitDir: validated.gitDir };
}
import {
  implementPrompt,
  planPrompt,
  remediationPrompt,
  reviewPrompt,
  specialVerificationPrompt
} from "./prompts.js";
import { applyFinalizationRecords, buildPullRequestBody, prepareFinalizationRecords, validateFinalizationRecords } from "./finalize.js";
import { compileIssueExecutionPolicy, formatEffectivePolicy, mergePolicyFloor, strengthenPolicy } from "./workflow-requirements.js";
import { resolveModelProfile } from "./model-policy.js";
import { runPreflight } from "./preflight.js";
import { formatRunStatus } from "./status.js";
import { ActiveRunLock } from "./lock.js";
import {
  boundBlockerForGitHub,
  boundDiff,
  changedFilesOverflowBlockReason,
  checkPromptBudget,
  diffOverflowBlockReason,
  diffPayloadBlockReason,
  harnessPayloadBlockReason,
  issuePayloadBlockReason,
  resolvePayloadLimits,
  type PayloadLimits,
} from "./payloads.js";
import { HarnessOutputMissingError, HarnessOutputOverflowError, HarnessOutputParseError, HarnessTimeoutError } from "./harness.js";
import { assertPublicHistoryClean } from "./public-history.js";
import { ZodError } from "zod";
import type {
  ExecutionResult,
  ModelRole,
  OwnerDecisionRequest,
  ReviewFinding,
  ReviewKind,
  RunState,
  SpecialVerificationKind,
  WorkflowRequirementMode
} from "./types.js";

export interface RunnerOptions {
  watch?: boolean;
  pollSeconds?: number;
  /**
   * Owner-supplied public-history correction (issue #24). Only valid
   * on `resume` when the saved run is BLOCKED on forbidden internal
   * attribution. Stored as `correctedSummary` and used only for
   * changelog/PR-body inputs; the original execution summary is kept.
   */
  correctedSummary?: string;
}

export class WorkflowRunner {
  private readonly github: GitHubPort;
  private readonly harness: CodingHarness;
  private readonly stateStore: StateStore;
  private readonly git: GitOperations;
  private readonly verify: typeof runVerification;
  private readonly applyRecords: typeof applyFinalizationRecords;

  constructor(
    private readonly config: OrchestratorConfig,
    dependencies?: {
      github?: GitHubPort;
      harness?: CodingHarness;
      stateStore?: StateStore;
      git?: Partial<GitOperations>;
      verify?: typeof runVerification;
      applyRecords?: typeof applyFinalizationRecords;
    }
  ) {
    this.github = guardOperations(dependencies?.github ?? new GitHubClient(config.repository, process.env.GITHUB_TOKEN, config.githubLimits, { decisionOwner: config.decisionOwner }));
    this.harness = guardOperations(dependencies?.harness ?? new CodexCliHarness({ timeoutMs: config.harnessLimits?.timeoutMs ?? DEFAULT_HARNESS_TIMEOUT_MS }));
    this.stateStore = guardOperations(dependencies?.stateStore ?? new StateStore(config.statePath));
    this.git = guardOperations({ ...productionGitOperations, ...dependencies?.git });
    this.verify = dependencies?.verify ?? runVerification;
    this.applyRecords = dependencies?.applyRecords ?? applyFinalizationRecords;
  }

  async runNext(options: RunnerOptions = {}): Promise<void> {
    return this.withLock(async () => {
      const resolved = await this.normalizeConfiguredPaths();
      await this.assertNoActiveRun();
      const item = await getNextBacklogItem(this.config.repositoryPath, this.config.backlogPath);
      await this.runIssueLocked(item.issueNumber, options, resolved);
    });
  }

  async runIssue(issueNumber: number, options: RunnerOptions = {}): Promise<void> {
    return this.withLock(() => this.runIssueLocked(issueNumber, options));
  }

  /**
   * Resolve and validate repository/record boundaries before preflight and
   * before any Git, harness or finalization write. Normalizes the active
   * configuration in place so every downstream consumer (preflight, worktree,
   * verification, finalization evidence checks) uses the same canonical
   * repository root and repository-relative record paths.
   */
  private async normalizeConfiguredPaths(): Promise<ResolvedRepositoryPaths> {
    return normalizeConfigPaths(this.config);
  }

  private async runIssueLocked(
    issueNumber: number,
    options: RunnerOptions = {},
    /** Already-normalized paths from this same locked section, if the caller has them. */
    preResolved?: ResolvedRepositoryPaths
  ): Promise<void> {
    // Backlog selection resolves the configuration to pick an issue; re-deriving
    // it here would spawn the discovery `git rev-parse` processes a second time
    // for an answer that cannot have changed under the held lock.
    const resolved = preResolved ?? (await this.normalizeConfiguredPaths());
    console.log(`Resolved repository paths:\n${formatResolvedPaths(resolved)}`);
    await this.assertNoActiveRun();
    const issue = await this.github.getIssue(issueNumber);
    const policy = compileIssueExecutionPolicy(issue.body, this.config);
    console.log(`Effective workflow policy for #${issue.number}:\n${formatEffectivePolicy(policy)}`);
    console.log(`GitHub API bounds: ${formatGitHubLimits(this.config.githubLimits)}`);
    console.log(`Payload bounds: ${formatPayloadLimits(this.payloadLimits())}`);
    console.log(`Harness bounds: ${formatHarnessLimits(this.harnessTimeoutMs())}`);
    const now = new Date().toISOString();
    let state: RunState = {
      schemaVersion: 1,
      repository: this.config.repository,
      repositoryPath: this.config.repositoryPath,
      resolvedPaths: {
        repositoryRoot: resolved.repositoryRoot,
        backlogRel: resolved.backlogRel,
        changelogRel: resolved.changelogRel
      },
      issueNumber: issue.number,
      issueTitle: issue.title,
      state: "PREFLIGHT",
      branch: branchName(issue.number, issue.title),
      policy,
      reviewCycle: 0,
      verificationRemediationCycle: 0,
      reviews: [],
      specialVerifications: [],
      ownerDecisions: [],
      createdAt: now,
      updatedAt: now
    };
    await this.stateStore.save(state);

    if (await this.blockOnOversizedIssue(state, issue)) return;

    const preflight = await runPreflight({ config: this.config, github: this.github, issue, policy, pin: basePin(resolved), git: this.git });
    if (!preflight.passed) {
      await this.block(state, issue, `Pre-flight failed:\n${preflight.blockers.map((item) => `- ${item}`).join("\n")}`, { notify: false });
      return;
    }

    state = await this.stateStore.transition(state, "PLANNING");
    await this.planAndContinue(state, issue, options, basePin(resolved));
  }

  private async assertNoActiveRun(): Promise<void> {
    const existing = await this.stateStore.load();
    if (existing && !isFinished(existing.state)) {
      throw new Error(`Active run already exists for #${existing.issueNumber} (${existing.state}). Use resume.`);
    }
  }

  /**
   * Prove the run's worktree belongs to this run before harness, Git-mutation
   * or SHA-acceptance use. Returns the validated binding, or null after
   * recording a BLOCKED handoff (the caller then reloads the blocked state).
   */
  private async requireWorktree(state: RunState, issue: GitHubIssue): Promise<ValidatedWorktree | null> {
    try {
      return await assertIssueWorktree({
        repoRoot: this.config.repositoryPath,
        worktreePath: state.worktreePath!,
        issueNumber: issue.number,
        branch: state.branch
      });
    } catch (error) {
      await this.block(state, issue, `Issue worktree identity check failed: ${errorMessage(error)}`);
      return null;
    }
  }

  /**
   * A configuration edit between run and resume must not silently redirect
   * the run at a different repository or record files. Compare the
   * re-resolved configuration against the paths persisted at creation,
   * before any GitHub read, preflight, harness or Git use. Mismatches and
   * pre-boundary states fail locally with an actionable error: the saved
   * checkpoint is left byte-identical (so the original stage, pending
   * decision and any existing blocker survive) and no GitHub mutation
   * occurs. Restoring the creation-time configuration lets resume continue
   * from the preserved checkpoint.
   */
  private async checkResumePaths(state: RunState, resolved: ResolvedRepositoryPaths): Promise<void> {
    const saved = state.resolvedPaths;
    if (saved?.repositoryRoot && saved.backlogRel && saved.changelogRel) {
      const mismatch = resolvedPathMismatch(resolved, {
        repositoryRoot: saved.repositoryRoot,
        backlogRel: saved.backlogRel,
        changelogRel: saved.changelogRel
      });
      if (mismatch) {
        throw new InvalidRepositoryPathError(
          `Configured repository paths no longer match the saved run for #${state.issueNumber}: ${mismatch}. Restore the configuration paths the run was created with, then resume. The saved ${state.state} checkpoint is unchanged.`);
      }
      return;
    }
    throw new InvalidRepositoryPathError(
      `The saved run for #${state.issueNumber} predates repository path-boundary enforcement and carries no validated record to compare against. Inspect the saved state and start a fresh run with the intended configuration. The saved checkpoint is unchanged.`);
  }

  async resume(options: RunnerOptions = {}): Promise<void> {
    return this.withLock(() => this.resumeLocked(options));
  }

  private async resumeLocked(options: RunnerOptions = {}): Promise<void> {
    const resolved = await this.normalizeConfiguredPaths();
    console.log(`Resolved repository paths:\n${formatResolvedPaths(resolved)}`);
    let state = await this.stateStore.load();
    if (!state) throw new Error("No saved workflow run exists.");
    if (isFinished(state.state)) throw new Error(`Run #${state.issueNumber} is already ${state.state}.`);
    await this.checkResumePaths(state, resolved);

    const issue = await this.github.getIssue(state.issueNumber);
    const merged = mergePolicyFloor(state.policy, compileIssueExecutionPolicy(issue.body, this.config));
    state = {
      ...state,
      state: state.pendingDecision ? "WAITING_FOR_OWNER" : state.state,
      policy: merged.policy,
      ...(merged.strengthened ? {
        plan: undefined,
        reviews: [],
        specialVerifications: [],
        reviewedSha: undefined,
        pendingRemediationFindings: undefined,
        pendingRemediationSource: undefined,
        pendingRemediationOwnerContinuation: undefined
      } : {}),
      updatedAt: new Date().toISOString()
    };
    console.log(`Effective workflow policy for #${issue.number}:\n${formatEffectivePolicy(state.policy)}`);
    console.log(`GitHub API bounds: ${formatGitHubLimits(this.config.githubLimits)}`);
    console.log(`Payload bounds: ${formatPayloadLimits(this.payloadLimits())}`);
    console.log(`Harness bounds: ${formatHarnessLimits(this.harnessTimeoutMs())}`);
    await this.stateStore.save(state);
    console.log(`Recovered workflow status:\n${formatRunStatus(state, this.payloadLimits().statusBytes)}`);

    // An issue that grew oversized while paused must not resume
    // write-capable work on a truncated contract.
    if (issuePayloadBlockReason(issue.body, this.payloadLimits())) {
      await this.blockOnOversizedIssue(state, issue);
      return;
    }

    if (options.correctedSummary !== undefined) {
      state = await this.acceptCorrectedSummary(state, issue, options.correctedSummary);
    }

    if (state.state === "BLOCKED") {
      // Durable SHA boundary is the safety gate, never diagnostic wording:
      // whenever a rejected-write record exists, recovery requires both a
      // clean tree and HEAD equal to the pre-call SHA. A clean tree alone
      // never clears a worker-created commit. Legacy blockers without the
      // record keep the dirty-only check as an owner-accepted compat exception.
      if (state.rejectedWrite) {
        const record = state.rejectedWrite;
        if (!state.worktreePath || !(await pathExists(state.worktreePath))) {
          await this.block(state, issue, `${state.blockedReason}\nThe ambiguous implementation worktree is unavailable; owner inspection or cleanup is required before retrying.`);
          return;
        }
        const recovered = await this.requireWorktree(state, issue);
        if (!recovered) return;
        const pin = worktreePin(recovered);
        if (record.headBefore === null) {
          await this.block(
            state,
            issue,
            `${state.blockedReason}\nThe ${record.stage} process produced no trustworthy result and the pre-call HEAD is unknown (headAfter ${record.headAfter ?? "unknown"}). The runner cannot prove restoration to an unknown SHA. Preserve or archive the worktree, inspect git status/diff/log, then start a fresh run.`,
          );
          return;
        }
        const currentHead = await this.git.headSha(pin);
        const clean = await this.git.isRepositoryClean(pin);
        if (currentHead !== record.headBefore || !clean) {
          const detail = !clean && currentHead !== record.headBefore
            ? `worktree is dirty and HEAD moved from ${record.headBefore} to ${currentHead}`
            : !clean
              ? `worktree is still dirty at ${currentHead}`
              : `HEAD is ${currentHead}, expected pre-call ${record.headBefore}; a clean tree alone does not accept a worker-created commit`;
          await this.block(state, issue, `${state.blockedReason}\nRejected ${record.stage} write not yet recovered (${detail}). Reset the worktree to ${record.headBefore} (e.g. git reset --hard ${record.headBefore}) and clean untracked partial writes, then run resume. Cleaning alone discards uncommitted progress but never accepts a commit.`);
          return;
        }
      } else if (isAmbiguousWriteBlocker(state)) {
        if (!state.worktreePath || !(await pathExists(state.worktreePath))) {
          await this.block(state, issue, `${state.blockedReason}\nThe ambiguous implementation worktree is unavailable; owner inspection or cleanup is required before retrying.`);
          return;
        }
        // Identity, not just existence: a replacement tree must not inherit
        // the ambiguous-write recovery.
        const recovered = await this.requireWorktree(state, issue);
        if (!recovered) return;
        if (!(await this.git.isRepositoryClean(worktreePin(recovered)))) {
          await this.block(state, issue, `${state.blockedReason}\nThe implementation worktree is still dirty. Clean it or explicitly resolve the partial changes before retrying.`);
          return;
        }
      }
      const preflight = await runPreflight({ config: this.config, github: this.github, issue, policy: state.policy, pin: basePin(resolved), git: this.git });
      if (!preflight.passed) {
        await this.block(state, issue, `Pre-flight still fails:\n${preflight.blockers.map((item) => `- ${item}`).join("\n")}`, { notify: false });
        return;
      }
      // Clear the SHA boundary atomically with the successful transition out
      // of BLOCKED; a new rejection will persist a fresh record.
      // Finalization-ready runs (plan + completed execution + reviewed SHA)
      // return to FINALIZING so resume retries record preparation with the
      // fresh issue title / corrected summary instead of re-running
      // implementation/review harness stages (issue #24).
      const resumeState = isFinalizationReady(state) ? "FINALIZING" : state.plan ? "IMPLEMENTING" : "PLANNING";
      state = { ...state, state: resumeState, blockedReason: undefined, rejectedWrite: undefined, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
    } else if (state.rejectedWrite) {
      // A rejected-write record must never survive outside BLOCKED: fail
      // closed rather than running write-capable work over untrusted writes.
      await this.block(state, issue, `Unresolved rejected ${state.rejectedWrite.stage} write (pre-call HEAD ${state.rejectedWrite.headBefore ?? "unknown"}, observed ${state.rejectedWrite.headAfter ?? "unknown"}). Recover via resume with the worktree reset to the pre-call SHA before further execution.`);
      return;
    }

    if (state.state === "WAITING_FOR_OWNER") {
      const gated = await this.waitForDecision(state, options);
      state = gated.state;
      if (!gated.answer) {
        const hint = gated.nearMiss
          ? ` ${formatDecisionNearMiss(gated.nearMiss, resolveDecisionOwner(this.config) ?? "the configured decisionOwner")}`
          : "";
        throw new Error(`No owner \`/decision ...\` reply found on the issue yet. Only @${resolveDecisionOwner(this.config) ?? "the configured decisionOwner"} can answer.${hint}`);
      }
      state = await this.recordOwnerDecision(state, gated.answer);
    }

    if (!state.plan) {
      state = await this.stateStore.transition(state, "PLANNING");
      await this.planAndContinue(state, issue, options, basePin(resolved));
      return;
    }

    await this.continueWorkflow(state, issue, options, basePin(resolved));
  }

  private async planAndContinue(state: RunState, issue: GitHubIssue, options: RunnerOptions, pin: GitPin): Promise<void> {
    if (await this.blockOnOversizedIssue(state, issue)) return;
    const prompt = planPrompt({
      issueNumber: issue.number,
      issueTitle: issue.title,
      issueBody: issue.body,
      policy: state.policy
    });
    const overBudget = checkPromptBudget(prompt, this.payloadLimits().promptBytes);
    if (overBudget) {
      await this.block(state, issue, overBudget);
      return;
    }
    let plan: Awaited<ReturnType<CodingHarness["plan"]>>;
    try {
      plan = await this.harness.plan(
        this.config.repositoryPath,
        prompt,
        this.profile("plan", state)
      );
    } catch (error) {
      if (isHarnessTimeout(error)) {
        await this.block(state, issue, `Harness plan timed out (${errorMessage(error)}). No plan was accepted.`);
        return;
      }
      if (isHarnessOutputFailure(error)) {
        await this.block(state, issue, `Harness plan output was rejected (${errorMessage(error)}). No plan was accepted.`);
        return;
      }
      if (isHarnessOutputMissing(error)) {
        await this.block(state, issue, `Harness plan output file is missing or unreadable (${errorMessage(error)}). No plan was accepted.`);
        return;
      }
      throw error;
    }
    const oversized = harnessPayloadBlockReason(plan, this.payloadLimits());
    if (oversized) {
      await this.block(state, issue, oversized);
      return;
    }

    state = { ...state, plan, updatedAt: new Date().toISOString() };
    await this.stateStore.save(state);

    if (state.policy.requirements.ownerDecisionFirst && plan.status !== "NEEDS_OWNER") {
      await this.block(state, issue, "Workflow requirements demand an owner decision first, but planning did not produce that decision.");
      return;
    }

    if (plan.status === "NEEDS_OWNER") {
      const gated = await this.requestOwnerDecision(state, issue, plan.decision!, options);
      if (!gated) return;
      state = gated;
    }

    await this.continueWorkflow(state, issue, options, pin);
  }

  private async continueWorkflow(state: RunState, issue: GitHubIssue, options: RunnerOptions, pin: GitPin): Promise<void> {
    if (state.pendingDecision) throw new GitHubRequestError("Unanswered owner decision prevents write-capable execution. Resume the owner gate first.");
    state = await this.ensureWorktree(state, issue, pin);
    if (state.state === "BLOCKED") return;
    if (state.state === "FINALIZING") {
      await this.finalize(state, issue);
      return;
    }

    if (state.pendingRemediationFindings?.length) {
      // A durable owner continuation carries the admission of its paused
      // attempt across the WAITING_FOR_OWNER gate; otherwise this is a
      // resumed retry subject to >= exhaustion.
      const continuation = state.pendingRemediationOwnerContinuation === true;
      const remediated = await this.completePendingRemediation(state, issue, options, continuation ? { freshlyScheduled: true } : undefined);
      if (!remediated) return;
      state = remediated;
    }

    if (!state.implementationSha) {
      const implemented = await this.completeImplementation(state, issue, options);
      if (!implemented) return;
      state = implemented;
    }

    const specialVerified = await this.completeSpecialVerification(state, issue, options);
    if (!specialVerified) return;
    state = specialVerified;

    const reviewed = await this.completeReviews(state, issue, options);
    if (!reviewed) return;
    state = reviewed;

    await this.finalize(state, issue);
  }

  private async ensureWorktree(state: RunState, issue: GitHubIssue, base: GitPin): Promise<RunState> {
    const worktreePath = state.worktreePath ?? expectedIssueWorktreePath(this.config.repositoryPath, issue.number);

    if (!state.worktreePath) {
      state = { ...state, worktreePath, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
    }
    console.log(`Resolved worktree path:\n${worktreePath}`);

    if (!(await pathExists(worktreePath))) {
      if (state.baseSha) {
        return this.block(state, issue, `Saved worktree no longer exists: ${worktreePath}`);
      }
      // Creation-path failures are admission rejections, not mid-run
      // integrity failures: a rejected destination must cause zero GitHub,
      // harness or worktree writes, so boundary violations propagate as a
      // local error (resume retries after the owner removes the cause)
      // instead of a blocker comment.
      try {
        await createIssueWorktree({
          pin: base,
          baseBranch: this.config.baseBranch,
          branch: state.branch,
          worktreePath,
          backlogCheck: { path: this.config.backlogPath, issueNumber: issue.number }
        });
      } catch (error) {
        if (error instanceof InvalidRepositoryPathError) throw error;
        if (error instanceof MissingWorktreeBacklogRowError) {
          return this.block(state, issue, error.message, { notify: false });
        }
        return this.block(state, issue, `Could not create isolated worktree: ${errorMessage(error)}`);
      }
      // Freshly created worktrees are validated without a blocker comment so
      // a rejected destination still causes zero GitHub calls; our own
      // registration is rolled back first.
      try {
        await assertIssueWorktree({
          repoRoot: this.config.repositoryPath,
          worktreePath,
          issueNumber: issue.number,
          branch: state.branch
        });
      } catch (error) {
        await removeCreatedWorktree({ pin: base, branch: state.branch, worktreePath });
        throw new InvalidRepositoryPathError(`Issue worktree identity check failed after creation: ${errorMessage(error)}`);
      }
    }

    // Validate pre-existing and freshly created worktrees alike before any
    // harness, Git-mutation or SHA-acceptance use.
    const validated = await this.requireWorktree(state, issue);
    if (!validated) {
      return (await this.stateStore.load()) ?? state;
    }
    const pin = worktreePin(validated);

    if (!state.baseSha) {
      state = { ...state, baseSha: await this.git.headSha(pin), updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
    }
    // Filename listings are capture-bounded at the Git boundary (1 MiB
    // anti-amplification ceiling); overflow blocks before write-capable work.
    const strengthenFiles = await this.boundedChangedFiles(pin, `origin/${this.config.baseBranch}`, await this.git.headSha(pin), issue, state, "No write-capable work was started.");
    if (!strengthenFiles) return (await this.stateStore.load()) ?? state;
    const inferredPolicy = strengthenPolicy(state.policy, issue.body, strengthenFiles);
    if (JSON.stringify(inferredPolicy.requirements) !== JSON.stringify(state.policy.requirements)) {
      state = { ...state, policy: inferredPolicy, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
    }
    return state;
  }

  private async completeImplementation(
    state: RunState,
    issue: GitHubIssue,
    options: RunnerOptions
  ): Promise<RunState | null> {
    const cwd = state.worktreePath!;
    // Bound reads below must target the validated tree even if metadata was
    // retargeted since ensureWorktree (the pre-commit re-proof follows the
    // harness window regardless).
    const admitted = await this.requireWorktree(state, issue);
    if (!admitted) return null;
    const admittedPin = worktreePin(admitted);

    if (!state.execution || state.execution.status !== "COMPLETED") {
      const knownOwnerStop = state.execution?.status === "NEEDS_OWNER";
      if (!knownOwnerStop && state.state === "IMPLEMENTING" && !(await this.git.isRepositoryClean(admittedPin))) {
        await this.block(
          state,
          issue,
          "The previous implementation process ended with uncommitted changes but no completed structured result. Refusing to guess whether the partial write is safe to resume."
        );
        return null;
      }

      state = await this.stateStore.transition(state, "IMPLEMENTING");
      const implementPromptText = implementPrompt({
        issueNumber: issue.number,
        issueTitle: issue.title,
        issueBody: issue.body,
        policy: state.policy,
        plan: state.plan!,
        ownerDecisions: state.ownerDecisions
      });
      const implementOverBudget = checkPromptBudget(implementPromptText, this.payloadLimits().promptBytes);
      if (implementOverBudget) {
        await this.block(state, issue, implementOverBudget);
        return null;
      }
      const implementHeadBefore = await this.git.headSha(admittedPin);
      let execution: Awaited<ReturnType<CodingHarness["implement"]>>;
      try {
        execution = await this.harness.implement(
          cwd,
          implementPromptText,
          this.profile("implement", state)
        );
      } catch (error) {
        if (isHarnessTimeout(error)) {
          await this.blockOnRejectedWrite(state, issue, {
            stage: "implementation",
            reason: `Harness implementation timed out (${errorMessage(error)}). No execution result was accepted.`,
            headBefore: implementHeadBefore,
          });
          return null;
        }
        if (isHarnessOutputFailure(error)) {
          await this.blockOnRejectedWrite(state, issue, {
            stage: "implementation",
            reason: `Harness implementation output was rejected (${errorMessage(error)}). No execution result was accepted.`,
            headBefore: implementHeadBefore,
          });
          return null;
        }
        if (isHarnessOutputMissing(error)) {
          await this.block(state, issue, `Harness implementation output file is missing or unreadable (${errorMessage(error)}). No execution result was accepted.`);
          return null;
        }
        throw error;
      }
      const executionOversized = harnessPayloadBlockReason(execution, this.payloadLimits());
      if (executionOversized) {
        await this.blockOnRejectedWrite(state, issue, {
          stage: "implementation",
          reason: executionOversized,
          headBefore: implementHeadBefore,
        });
        return null;
      }
      state = { ...state, execution, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);

      if (execution.status === "BLOCKED") {
        await this.block(state, issue, execution.summary || execution.risks.join("; "));
        return null;
      }
      if (execution.status === "NEEDS_OWNER") {
        const gated = await this.requestOwnerDecision(state, issue, execution.decision!, options);
        if (!gated) return null;
        state = gated;
        return this.completeImplementation(state, issue, options);
      }
    }

    state = await this.stateStore.transition(state, "VERIFYING");
    let verification = await this.verify(cwd, state.policy.validation ?? this.config.validation, this.config.commandLimits ?? defaultCommandLimits);
    state = { ...state, verification, updatedAt: new Date().toISOString() };
    await this.stateStore.save(state);

    const initialOverflow = findOutputOverflowCheck(verification);
    if (initialOverflow) {
      await this.block(state, issue, verificationOutputOverflowReason(initialOverflow, this.commandOutputBound(), "Deterministic verification"));
      return null;
    }

    while (!verification.passed) {
      if (state.verificationRemediationCycle >= this.config.maxVerificationRemediations) {
        await this.block(state, issue, "Configured deterministic verification still fails after the verification remediation budget was exhausted.");
        return null;
      }
      state = {
        ...state,
        verificationRemediationCycle: state.verificationRemediationCycle + 1,
        pendingRemediationSource: "verification",
        pendingRemediationFindings: verificationFailures(verification),
        updatedAt: new Date().toISOString()
      };
      await this.stateStore.save(state);
      const remediated = await this.completePendingRemediation(state, issue, options, { freshlyScheduled: true });
      if (!remediated) return null;
      state = remediated;
      verification = state.verification!;
    }

    if (!state.implementationSha) {
      // The harness window since ensureWorktree allows metadata retargeting:
      // re-prove identity (including the common-dir relationship) before the
      // orchestrator commits and accepts SHA evidence.
      const preCommit = await this.requireWorktree(state, issue);
      if (!preCommit) return null;
      const sha = await this.git.commitAll(worktreePin(preCommit), `Implement #${issue.number}: ${issue.title}`);
      state = {
        ...state,
        implementationSha: sha,
        verificationSha: sha,
        updatedAt: new Date().toISOString()
      };
      await this.stateStore.save(state);
    }
    return state;
  }

  private async completePendingRemediation(
    state: RunState,
    issue: GitHubIssue,
    options: RunnerOptions,
    admission: { freshlyScheduled: boolean } = { freshlyScheduled: false },
  ): Promise<RunState | null> {
    const findings = state.pendingRemediationFindings;
    if (!findings?.length) return state;
    // Attempt admission: scheduling sites reserve one charged attempt and
    // call with freshlyScheduled=true, which may run when its counter equals
    // the maximum (0→1 with max 1 is the first budgeted attempt). Resumed
    // retries (continueWorkflow/resume) use >= exhaustion so repeated
    // rejected resumes cannot incur unlimited worker cost. A durable owner
    // continuation token grants one continuation of the same attempt when a
    // NEEDS_OWNER answer arrives on a later resume; it is consumed before the
    // next harness call so later rejected retries still enforce >=. Both
    // existing scheduling and rejection increments are retained (double-charge
    // is conservative); this gate only enforces the bound.
    const effectiveFresh = admission.freshlyScheduled || state.pendingRemediationOwnerContinuation === true;
    const source = state.pendingRemediationSource;
    if (source === "review") {
      const max = this.config.maxReviewCycles ?? 2;
      if (effectiveFresh ? state.reviewCycle > max : state.reviewCycle >= max) {
        await this.block({ ...state, pendingRemediationOwnerContinuation: undefined }, issue, `Required review still has ${findings.length} actionable finding(s) after the review remediation budget was exhausted.`);
        return null;
      }
    } else if (source === "verification") {
      const max = this.config.maxVerificationRemediations ?? 1;
      if (effectiveFresh ? state.verificationRemediationCycle > max : state.verificationRemediationCycle >= max) {
        await this.block({ ...state, pendingRemediationOwnerContinuation: undefined }, issue, `Required verification still has ${findings.length} actionable finding(s) after the verification remediation budget was exhausted.`);
        return null;
      }
    }
    const cwd = state.worktreePath!;
    // Prove worktree identity before the harness window so a rejected result
    // can be compared against the pre-call tree (see blockOnRejectedWrite).
    const admitted = await this.requireWorktree(state, issue);
    if (!admitted) return null;
    const remediateHeadBefore = await this.git.headSha(worktreePin(admitted));

    // Consume a durable owner continuation (if any) atomically with the FIXING
    // transition: the next harness call belongs to the admitted attempt, and
    // any later rejected retry must face the resumed >= gate.
    state = await this.stateStore.transition({ ...state, pendingRemediationOwnerContinuation: undefined }, "FIXING");
    const remediationPromptText = remediationPrompt({
      issueNumber: issue.number,
      issueTitle: issue.title,
      issueBody: issue.body,
      policy: state.policy,
      ownerDecisions: state.ownerDecisions,
      findings
    });
    const remediationOverBudget = checkPromptBudget(remediationPromptText, this.payloadLimits().promptBytes);
    if (remediationOverBudget) {
      await this.block(state, issue, remediationOverBudget);
      return null;
    }
    let result: Awaited<ReturnType<CodingHarness["remediate"]>>;
    try {
      result = await this.harness.remediate(
        cwd,
        remediationPromptText,
        this.profile("remediate", state)
      );
    } catch (error) {
      if (isHarnessTimeout(error)) {
        await this.blockOnRejectedWrite(state, issue, {
          stage: "remediation",
          reason: `Harness remediation timed out (${errorMessage(error)}). No remediation result was accepted.`,
          headBefore: remediateHeadBefore,
        });
        return null;
      }
      if (isHarnessOutputFailure(error)) {
        await this.blockOnRejectedWrite(state, issue, {
          stage: "remediation",
          reason: `Harness remediation output was rejected (${errorMessage(error)}). No remediation result was accepted.`,
          headBefore: remediateHeadBefore,
        });
        return null;
      }
      if (isHarnessOutputMissing(error)) {
        await this.block(state, issue, `Harness remediation output file is missing or unreadable (${errorMessage(error)}). No remediation result was accepted.`);
        return null;
      }
      throw error;
    }
    const remediationOversized = harnessPayloadBlockReason(result, this.payloadLimits());
    if (remediationOversized) {
      await this.blockOnRejectedWrite(state, issue, {
        stage: "remediation",
        reason: remediationOversized,
        headBefore: remediateHeadBefore,
      });
      return null;
    }

    if (result.status === "BLOCKED") {
      await this.block(state, issue, result.summary || result.risks.join("; "));
      return null;
    }
    if (result.status === "NEEDS_OWNER") {
      // Pass the admission through the owner gate: the token is set on the
      // state entering WAITING_FOR_OWNER so both the gate checkpoint and the
      // acknowledged comment-identity save carry it. No second save follows,
      // so a crash after the checkpoint cannot lose the admission. Never set
      // at scheduling time.
      const gated = await this.requestOwnerDecision(state, issue, result.decision!, options, {
        preserveAdmission: true,
      });
      if (!gated) return null;
      // Owner-decision continuation belongs to the already-admitted attempt;
      // propagate the admission flag so a budgeted NEEDS_OWNER flow is not
      // rejected as an exhausted retry.
      return this.completePendingRemediation(gated, issue, options, admission);
    }

    state = await this.stateStore.transition(state, "VERIFYING");
    const verification = await this.verify(cwd, state.policy.validation ?? this.config.validation, this.config.commandLimits ?? defaultCommandLimits);
    state = { ...state, verification, updatedAt: new Date().toISOString() };
    await this.stateStore.save(state);
    const postRemediationOverflow = findOutputOverflowCheck(verification);
    if (postRemediationOverflow) {
      await this.block(state, issue, verificationOutputOverflowReason(postRemediationOverflow, this.commandOutputBound(), "Deterministic verification after remediation"));
      return null;
    }
    if (!verification.passed) {
      await this.block(state, issue, "Deterministic verification failed after remediation.");
      return null;
    }

    const preCommit = await this.requireWorktree(state, issue);
    if (!preCommit) return null;
    const sha = await this.git.commitAll(worktreePin(preCommit), `Address #${issue.number} review and verification findings`);
    state = {
      ...state,
      implementationSha: sha,
      verificationSha: sha,
      pendingRemediationFindings: undefined,
      pendingRemediationSource: undefined,
      pendingRemediationOwnerContinuation: undefined,
      updatedAt: new Date().toISOString()
    };
    await this.stateStore.save(state);
    return state;
  }

  private async completeSpecialVerification(
    state: RunState,
    issue: GitHubIssue,
    options: RunnerOptions
  ): Promise<RunState | null> {
    const cwd = state.worktreePath!;
    // Bound reads must target the validated tree; the pin makes them immune
    // to metadata retargeting during verification (commit-time re-proof and
    // finalization re-proofs follow downstream regardless).
    const admitted = await this.requireWorktree(state, issue);
    if (!admitted) return null;
    const pin = worktreePin(admitted);

    while (true) {
      const sha = await this.git.headSha(pin);
      const changedFiles = await this.boundedChangedFiles(pin, `origin/${this.config.baseBranch}`, sha, issue, state, "No verification result was accepted.");
      if (!changedFiles) return null;
      const kinds = requiredSpecialVerifications(state, issue, changedFiles);
      state = { ...state, requiredSpecialVerifications: kinds };
      await this.stateStore.save(state);
      const failures: ReviewFinding[] = [];

      for (const kind of kinds) {
        const existing = state.specialVerifications.find(
          (record) => record.commitSha === sha && record.result.kind === kind && record.result.passed
        );
        if (existing) continue;

        state = await this.stateStore.transition(state, "SPECIAL_VERIFYING");
        const specialPromptText = specialVerificationPrompt({
          kind,
          issueNumber: issue.number,
          issueTitle: issue.title,
          issueBody: issue.body,
          policy: state.policy,
          plannedVerification: state.plan?.verificationPlan ?? []
        });
        const specialOverBudget = checkPromptBudget(specialPromptText, this.payloadLimits().promptBytes);
        if (specialOverBudget) {
          await this.block(state, issue, specialOverBudget);
          return null;
        }
        let result: Awaited<ReturnType<CodingHarness["verify"]>>;
        try {
          result = await this.harness.verify(
            cwd,
            specialPromptText,
            this.profile(modelRoleForVerification(kind), state)
          );
        } catch (error) {
          if (isHarnessTimeout(error)) {
            if (!(await this.git.isRepositoryClean(pin))) {
              await this.block(state, issue, `${kind} verification modified tracked/untracked non-ignored files. Verification stages are not allowed to mutate the proposed implementation.`);
              return null;
            }
            await this.block(state, issue, `Harness ${kind} verification timed out (${errorMessage(error)}). No verification result was accepted.`);
            return null;
          }
          if (isHarnessOutputFailure(error)) {
            if (!(await this.git.isRepositoryClean(pin))) {
              await this.block(state, issue, `${kind} verification modified tracked/untracked non-ignored files. Verification stages are not allowed to mutate the proposed implementation.`);
              return null;
            }
            await this.block(state, issue, `Harness ${kind} verification output was rejected (${errorMessage(error)}). No verification result was accepted.`);
            return null;
          }
          if (isHarnessOutputMissing(error)) {
            if (!(await this.git.isRepositoryClean(pin))) {
              await this.block(state, issue, `${kind} verification modified tracked/untracked non-ignored files. Verification stages are not allowed to mutate the proposed implementation.`);
              return null;
            }
            await this.block(state, issue, `Harness ${kind} verification output file is missing or unreadable (${errorMessage(error)}). No verification result was accepted.`);
            return null;
          }
          throw error;
        }
        // A dirty tree after verification is a scope violation regardless of
        // output size, so the cleanliness proof precedes payload acceptance.
        if (!(await this.git.isRepositoryClean(pin))) {
          await this.block(state, issue, `${kind} verification modified tracked/untracked non-ignored files. Verification stages are not allowed to mutate the proposed implementation.`);
          return null;
        }
        const specialOversized = harnessPayloadBlockReason(result, this.payloadLimits());
        if (specialOversized) {
          await this.block(state, issue, specialOversized);
          return null;
        }

        state = {
          ...state,
          specialVerifications: [
            ...state.specialVerifications,
            { commitSha: sha, result, createdAt: new Date().toISOString() }
          ],
          updatedAt: new Date().toISOString()
        };
        await this.stateStore.save(state);
        if (!result.passed) failures.push(...result.findings.filter((finding) => finding.severity !== "FOLLOW_UP"));
      }

      if (!failures.length) {
        const failedWithoutActionable = kinds.some((kind) =>
          state.specialVerifications.some(
            (record) => record.commitSha === sha && record.result.kind === kind && !record.result.passed
          )
        );
        if (failedWithoutActionable) {
          await this.block(state, issue, "Required special verification failed without an actionable in-scope finding; owner/environment attention is required.");
          return null;
        }
        return state;
      }

      if (state.verificationRemediationCycle >= this.config.maxVerificationRemediations) {
        await this.block(state, issue, "Required special verification still fails after the verification remediation budget was exhausted.");
        return null;
      }

      state = {
        ...state,
        verificationRemediationCycle: state.verificationRemediationCycle + 1,
        pendingRemediationSource: "verification",
        pendingRemediationFindings: failures,
        updatedAt: new Date().toISOString()
      };
      await this.stateStore.save(state);
      const remediated = await this.completePendingRemediation(state, issue, options, { freshlyScheduled: true });
      if (!remediated) return null;
      state = remediated;
    }
  }

  private async completeReviews(
    state: RunState,
    issue: GitHubIssue,
    options: RunnerOptions
  ): Promise<RunState | null> {
    const kinds: ReviewKind[] = [];
    if (state.policy.requirements.freshIndependentReview) kinds.push("independent");
    if (state.policy.requirements.adversarialSecurityReview) kinds.push("security");
    // Reviews read the real diff and SHAs: prove identity first so bound
    // reads target the validated tree.
    const admitted = await this.requireWorktree(state, issue);
    if (!admitted) return null;
    const pin = worktreePin(admitted);
    if (!kinds.length) {
      state = { ...state, reviewedSha: await this.git.headSha(pin), updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
      return state;
    }

    while (true) {
      const cwd = state.worktreePath!;
      const sha = await this.git.headSha(pin);
      // Filename listing is capture-bounded at the Git boundary; the full
      // diff below is capture-bounded too, so a large generated change blocks
      // without first materializing up to the process default in memory.
      const changedFiles = await this.boundedChangedFiles(pin, `origin/${this.config.baseBranch}`, sha, issue, state, "Narrow the implementation scope or split the issue before review. No review verdict was recorded.");
      if (!changedFiles) return null;
      let rawDiff: string;
      try {
        rawDiff = await diffAgainstBase(pin, this.config.baseBranch, this.payloadLimits().diffBytes);
      } catch (error) {
        if (error instanceof GitDiffOverflowError) {
          await this.block(state, issue, diffOverflowBlockReason(changedFiles, this.payloadLimits()));
          return null;
        }
        throw error;
      }
      // Fail closed on oversized diffs: an incomplete diff must never yield a
      // passing review. The file list stays visible so the owner knows what
      // was omitted and how to narrow or split the work.
      const oversizedDiff = diffPayloadBlockReason(rawDiff, changedFiles, this.payloadLimits());
      if (oversizedDiff) {
        await this.block(state, issue, oversizedDiff);
        return null;
      }
      const bounded = boundDiff(rawDiff, changedFiles, this.payloadLimits().diffBytes);
      const diff = bounded.text;
      const actionable: ReviewFinding[] = [];

      for (const kind of kinds) {
        const existing = state.reviews.find(
          (record) => record.commitSha === sha && record.kind === kind && record.result.verdict === "PASS"
        );
        if (existing) continue;

        state = await this.stateStore.transition(state, kind === "security" ? "SECURITY_REVIEWING" : "REVIEWING");
        const reviewPromptText = reviewPrompt({
          kind,
          issueNumber: issue.number,
          issueTitle: issue.title,
          issueBody: issue.body,
          policy: state.policy,
          diff,
          validation: state.verification?.checks.map((check) => `${check.command}: ${check.passed ? "passed" : "failed"}`) ?? []
        });
        const reviewOverBudget = checkPromptBudget(reviewPromptText, this.payloadLimits().promptBytes);
        if (reviewOverBudget) {
          await this.block(state, issue, reviewOverBudget);
          return null;
        }
        let review: Awaited<ReturnType<CodingHarness["review"]>>;
        try {
          review = await this.harness.review(
            cwd,
            reviewPromptText,
            this.profile(kind === "security" ? "security-review" : "independent-review", state)
          );
        } catch (error) {
          if (isHarnessTimeout(error)) {
            if (!(await this.git.isRepositoryClean(pin))) {
              await this.block(state, issue, `${kind} review changed the worktree. Reviews must be independent and read-only.`);
              return null;
            }
            await this.block(state, issue, `Harness ${kind} review timed out (${errorMessage(error)}). No review verdict was accepted.`);
            return null;
          }
          if (isHarnessOutputFailure(error)) {
            if (!(await this.git.isRepositoryClean(pin))) {
              await this.block(state, issue, `${kind} review changed the worktree. Reviews must be independent and read-only.`);
              return null;
            }
            await this.block(state, issue, `Harness ${kind} review output was rejected (${errorMessage(error)}). No review verdict was accepted.`);
            return null;
          }
          if (isHarnessOutputMissing(error)) {
            if (!(await this.git.isRepositoryClean(pin))) {
              await this.block(state, issue, `${kind} review changed the worktree. Reviews must be independent and read-only.`);
              return null;
            }
            await this.block(state, issue, `Harness ${kind} review output file is missing or unreadable (${errorMessage(error)}). No review verdict was accepted.`);
            return null;
          }
          throw error;
        }
        // A dirty tree after review is an independence violation regardless
        // of output size, so the cleanliness proof precedes payload acceptance.
        if (!(await this.git.isRepositoryClean(pin))) {
          await this.block(state, issue, `${kind} review changed the worktree. Reviews must be independent and read-only.`);
          return null;
        }
        const reviewOversized = harnessPayloadBlockReason(review, this.payloadLimits());
        if (reviewOversized) {
          await this.block(state, issue, reviewOversized);
          return null;
        }

        const record = { kind, commitSha: sha, result: review, createdAt: new Date().toISOString() };
        state = { ...state, reviews: [...state.reviews, record], updatedAt: new Date().toISOString() };
        await this.stateStore.save(state);
        const current = review.findings.filter((finding) => finding.severity !== "FOLLOW_UP");
        if (review.verdict === "FAIL" && !current.length) {
          await this.block(state, issue, `${kind} review returned FAIL without an actionable BLOCKER/DEFECT finding.`);
          return null;
        }
        actionable.push(...current);
      }

      if (!actionable.length) {
        state = { ...state, reviewedSha: sha, updatedAt: new Date().toISOString() };
        await this.stateStore.save(state);
        return state;
      }

      if (state.reviewCycle >= this.config.maxReviewCycles) {
        await this.block(state, issue, `Required review still has ${actionable.length} actionable finding(s) after the review remediation budget was exhausted.`);
        return null;
      }

      state = {
        ...state,
        reviewCycle: state.reviewCycle + 1,
        pendingRemediationSource: "review",
        pendingRemediationFindings: actionable,
        updatedAt: new Date().toISOString()
      };
      await this.stateStore.save(state);
      const remediated = await this.completePendingRemediation(state, issue, options, { freshlyScheduled: true });
      if (!remediated) return null;
      state = remediated;

      const specialVerified = await this.completeSpecialVerification(state, issue, options);
      if (!specialVerified) return null;
      state = specialVerified;
    }
  }

  private async finalize(state: RunState, issue: GitHubIssue): Promise<void> {
    try {
      await this.finalizeChecked(state, issue);
    } catch (error) {
      if (error instanceof InvalidRepositoryPathError) {
        const checkpoint = await this.stateStore.load() ?? state;
        await this.block(checkpoint, issue, `Finalization record boundary check failed: ${errorMessage(error)}`);
        return;
      }
      // Safety net for record-content failures (issue #24): public-history
      // and backlog-row errors must become a recoverable BLOCKED handoff,
      // never an unhandled throw that leaves FINALIZING without a blocker.
      // Transient GitHub/push errors still propagate to preserve the
      // FINALIZING + lastGitHubFailure retry path.
      if (isRecordContentError(error)) {
        const checkpoint = await this.stateStore.load() ?? state;
        await this.block(checkpoint, issue, finalizationRecordBlockReason(error, checkpoint.reviewedSha));
        return;
      }
      throw error;
    }
  }

  private async finalizeChecked(state: RunState, issue: GitHubIssue): Promise<void> {
    const cwd = state.worktreePath!;
    // Prove worktree identity first: the binding below derives from this
    // validation (never from a re-resolved path), and it precedes the
    // potentially write-capable final verification. Re-established fresh on
    // every resume, so a replacement can never become the trusted root.
    const validated = await this.requireWorktree(state, issue);
    if (!validated) return;
    let binding: WorktreeBinding = { root: validated.canonicalWorktree, dev: validated.dev, ino: validated.ino };
    let pin = worktreePin(validated);
    const checkRecords = (backlogAbs: string, changelogAbs: string) =>
      assertWorktreeRecordBounds(binding, { backlogAbs, changelogAbs });
    const checkConfiguredRecords = () =>
      checkRecords(join(cwd, this.config.backlogPath), join(cwd, this.config.changelogPath));
    let verification = state.verification;
    if (!state.finalSha) {
      state = await this.stateStore.transition(state, "FINAL_VERIFY");
      verification = await this.verify(cwd, state.policy.validation ?? this.config.validation, this.config.commandLimits ?? defaultCommandLimits);
      state = { ...state, verification, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
      const finalOverflow = findOutputOverflowCheck(verification);
      if (finalOverflow) {
        await this.block(state, issue, `${verificationOutputOverflowReason(finalOverflow, this.commandOutputBound(), "Final deterministic verification")} The reviewed commit is no longer eligible for publication until the bound is raised and verification is re-run via resume.`);
        return;
      }
      if (!verification.passed) {
        await this.block(state, issue, "Final deterministic verification failed. The reviewed commit is no longer eligible for publication.");
        return;
      }

      state = await this.stateStore.transition(state, "FINALIZING");
      // Final verification is write-capable and runs with the worktree as
      // cwd: re-prove Git identity (not just record bounds) before any SHA
      // acceptance, commit or push, and rebind both the filesystem binding
      // and the Git pin to the fresh proof. A `.git`-pointer swap during
      // verification must BLOCK here, never redirect publication.
      const postVerify = await this.requireWorktree(state, issue);
      if (!postVerify) return;
      binding = { root: postVerify.canonicalWorktree, dev: postVerify.dev, ino: postVerify.ino };
      pin = worktreePin(postVerify);
      // The pre-run boundary check cannot cover the harness window: re-prove
      // both records against the established binding before reading them.
      try {
        await checkConfiguredRecords();
      } catch (error) {
        await this.block(state, issue, `Finalization record boundary check failed: ${errorMessage(error)}`);
        return;
      }
      const currentSha = await this.git.headSha(pin);
      const allowed = new Set([this.config.backlogPath, this.config.changelogPath]);
      const dirtyFiles = await this.git.workingTreeFiles(pin);
      const unexpectedDirty = dirtyFiles.filter((file) => !allowed.has(file));
      if (unexpectedDirty.length) {
        await this.block(state, issue, `Finalization found unexpected worktree changes: ${unexpectedDirty.join(", ")}`);
        return;
      }

      let finalSha: string;
      if (currentSha === state.reviewedSha) {
        const findings = currentFindings(state, currentSha);
        const historyExecution = this.executionForHistory(state);
        let records;
        try {
          records = await prepareFinalizationRecords({
            repositoryPath: cwd,
            backlogPath: this.config.backlogPath,
            changelogPath: this.config.changelogPath,
            worktreeBinding: binding,
            repository: this.config.repository,
            issueNumber: issue.number,
            issueTitle: issue.title,
            execution: historyExecution,
            verification,
            reviewCycle: state.reviewCycle,
            findings,
            reviewsRequired: state.policy.requirements.freshIndependentReview || state.policy.requirements.adversarialSecurityReview,
            workflowRequirements: state.policy.requirements,
            historyDate: state.createdAt.slice(0, 10),
            publicHistoryBytes: this.payloadLimits().publicHistoryBytes
          });
        } catch (error) {
          await this.block(state, issue, finalizationRecordBlockReason(error, state.reviewedSha));
          return;
        }
        // Narrow the swap window to the minimum: re-prove the exact record
        // files `prepare` produced, against the same binding, before apply.
        try {
          await checkRecords(records.backlogPath, records.changelogPath);
        } catch (error) {
          await this.block(state, issue, `Finalization record boundary check failed before applying records: ${errorMessage(error)}`);
          return;
        }
        try {
          await this.applyRecords(records);
        } catch (error) {
          if (error instanceof InvalidRepositoryPathError) {
            await this.block(state, issue, `Finalization record boundary check failed: ${errorMessage(error)}`);
            return;
          }
          if (isRecordContentError(error)) {
            await this.block(state, issue, finalizationRecordBlockReason(error, state.reviewedSha));
            return;
          }
          throw error;
        }
        try {
          await checkRecords(records.backlogPath, records.changelogPath);
        } catch (error) {
          await this.block(state, issue, `Finalization record boundary check failed before committing: ${errorMessage(error)}`);
          return;
        }
        finalSha = await this.git.isRepositoryClean(pin) ? currentSha : await this.git.commitAll(pin, `Finalize #${issue.number}: ${issue.title}`);
      } else {
        const parent = await this.git.parentSha(pin, "HEAD");
        // The file-boundary proof is required: without it reconciliation must
        // not proceed. Overflow blocks instead of guessing.
        const files = await this.boundedChangedFiles(pin, state.reviewedSha!, currentSha, issue, state, "Finalization cannot proceed without its file-boundary proof.");
        if (!files) return;
        const unexpected = files.filter((file) => !allowed.has(file));
        if (parent !== state.reviewedSha || unexpected.length || !(await this.git.isRepositoryClean(pin))) {
          await this.block(state, issue, `Cannot reconcile finalization safely: expected one clean commit from reviewed SHA ${state.reviewedSha} changing only ${[...allowed].join(" and ")}; found parent ${parent ?? "none"}, files ${files.join(", ") || "none"}.`);
          return;
        }
        // Reconciliation reads cross the same swap window: prove the binding
        // before trusting their contents.
        try {
          await checkConfiguredRecords();
        } catch (error) {
          await this.block(state, issue, `Finalization record boundary check failed before reconciling records: ${errorMessage(error)}`);
          return;
        }
        let recoveredRecords;
        try {
          recoveredRecords = await prepareFinalizationRecords({
            repositoryPath: cwd,
            backlogPath: this.config.backlogPath,
            changelogPath: this.config.changelogPath,
            worktreeBinding: binding,
            repository: this.config.repository,
            issueNumber: issue.number,
            issueTitle: issue.title,
            execution: this.executionForHistory(state),
            verification,
            reviewCycle: state.reviewCycle,
            findings: currentFindings(state, state.reviewedSha!),
            reviewsRequired: state.policy.requirements.freshIndependentReview || state.policy.requirements.adversarialSecurityReview,
            workflowRequirements: state.policy.requirements,
            historyDate: state.createdAt.slice(0, 10),
            publicHistoryBytes: this.payloadLimits().publicHistoryBytes,
            sourceBacklog: await this.git.fileAtCommit(pin, state.reviewedSha!, this.config.backlogPath),
            sourceChangelog: await this.git.fileAtCommit(pin, state.reviewedSha!, this.config.changelogPath)
          });
          await validateFinalizationRecords(recoveredRecords);
        } catch (error) {
          if (error instanceof InvalidRepositoryPathError) {
            await this.block(state, issue, `Recovered finalization commit content is not the expected validated record update: ${errorMessage(error)}`);
            return;
          }
          if (isRecordContentError(error)) {
            await this.block(state, issue, finalizationRecordBlockReason(error, state.reviewedSha));
            return;
          }
          await this.block(state, issue, `Recovered finalization commit content is not the expected validated record update: ${errorMessage(error)}`);
          return;
        }
        finalSha = currentSha;
      }

      const finalParent = finalSha === state.reviewedSha ? null : await this.git.parentSha(pin, finalSha);
      // Same file-boundary requirement before publication: no proof, no push.
      const finalFiles = finalSha === state.reviewedSha ? [] : await this.boundedChangedFiles(pin, state.reviewedSha!, finalSha, issue, state, "Finalization cannot proceed without its file-boundary proof.");
      if (!finalFiles) return;
      if (finalSha !== state.reviewedSha && (finalParent !== state.reviewedSha || finalFiles.some((file) => !allowed.has(file)))) {
        await this.block(state, issue, `Finalization commit ${finalSha} does not match the reviewed SHA and allowed-record boundary.`);
        return;
      }
      // Persist this checkpoint before push so an interrupted push retries this exact SHA.
      state = { ...state, finalSha, updatedAt: new Date().toISOString() };
      await this.stateStore.save(state);
    } else {
      // No write-capable stage runs on this path, so the entry proof's pin
      // still applies; the pre-publication re-proof below refreshes it.
      const currentSha = await this.git.headSha(pin);
      if (currentSha !== state.finalSha || !(await this.git.isRepositoryClean(pin))) {
        await this.block(state, issue, `Saved finalization SHA ${state.finalSha} does not match a clean implementation worktree at ${currentSha}.`);
        return;
      }
      verification = state.verification;
    }

    if (!verification) {
      await this.block(state, issue, "Finalization has no persisted verification evidence.");
      return;
    }
    // Publication acts on this tree: prove Git identity once more (not just
    // record bounds) before push, so a `.git` swap after the commit proof
    // cannot redirect publication either.
    const prePush = await this.requireWorktree(state, issue);
    if (!prePush) return;
    pin = worktreePin(prePush);
    try {
      await checkConfiguredRecords();
    } catch (error) {
      await this.block(state, issue, `Finalization record boundary check failed before publication: ${errorMessage(error)}`);
      return;
    }
    await this.git.pushBranch(pin, state.branch);
    const findings = currentFindings(state, state.reviewedSha!);
    // Failure keeps FINALIZING intact: resume must reconcile publication, not
    // return to implementation/preflight and lose the final SHA boundary.
    // Record-content failures in the PR body (issue #24) still become a
    // recoverable BLOCKED handoff with the persisted finalSha intact.
    let prBody;
    try {
      prBody = buildPullRequestBody({ issueNumber: issue.number, execution: this.executionForHistory(state), verification, findings, workflowRequirements: state.policy.requirements, publicHistoryBytes: this.payloadLimits().publicHistoryBytes });
    } catch (error) {
      if (isRecordContentError(error)) {
        await this.block(state, issue, finalizationRecordBlockReason(error, state.reviewedSha));
        return;
      }
      throw error;
    }
    const existingPr = await this.github.findOpenPullRequestForIssue(issue.number, { head: state.branch, base: this.config.baseBranch });
    const pr = existingPr ?? await this.github.createPullRequest({
      title: issue.title,
      head: state.branch,
      base: this.config.baseBranch,
      body: prBody
    });
    state = { ...state, pullRequest: pr, updatedAt: new Date().toISOString() };
    state = await this.stateStore.transition(state, "READY_TO_MERGE");
    await this.github.comment(issue.number, `Implementation is complete and the required workflow gates pass. PR #${pr.number} is ready for owner review and merge: ${pr.url}`);
  }

  private async requestOwnerDecision(
    state: RunState,
    issue: GitHubIssue,
    decision: OwnerDecisionRequest,
    options: RunnerOptions,
    remediation?: { preserveAdmission: true },
  ): Promise<RunState | null> {
    // Remediation NEEDS_OWNER pauses carry a one-shot admission continuation
    // for an answer arriving on a later resume. It is set on the state
    // entering WAITING_FOR_OWNER so both the gate checkpoint and the
    // acknowledged comment-identity save persist it; a crash after either
    // save still leaves the admission durable. Plan/implementation callers
    // pass nothing, so the token is never set outside remediation. A request
    // with no acknowledged comment identity still cannot resume automatically
    // (see the throw below and waitForDecision's identity requirement).
    const gateEntry = remediation?.preserveAdmission ? { pendingRemediationOwnerContinuation: true as const } : {};
    state = { ...state, ...gateEntry, pendingDecision: decision, pendingDecisionComment: undefined, lastDecisionNearMiss: undefined, updatedAt: new Date().toISOString() };
    state = await this.stateStore.transition(state, "WAITING_FOR_OWNER");
    const request = await this.github.comment(
      issue.number,
      [
        "## Owner decision required",
        "",
        `**Category:** ${decision.category}`,
        `**Durability:** ${decision.durability}`,
        "",
        decision.question,
        "",
        `**Recommended:** ${decision.recommendation}`,
        decision.options?.length ? `\n**Options:**\n${decision.options.map((option) => `- ${option}`).join("\n")}` : "",
        decision.recordIn?.length ? `\nIf accepted as durable, record in: ${decision.recordIn.join(", ")}` : "",
        "",
        `Reply from @${resolveDecisionOwner(this.config) ?? "the configured decisionOwner"} with \`/decision <your answer>\` to continue.`,
        `Expected syntax: \`/decision <your answer>\` (case-insensitive command, literal space before a nonempty answer). Reply from the account above in a comment created strictly after this request. \`/decision: yes\` and a newline immediately after \`/decision\` do not count. Editing can fix syntax, but cannot fix an old or same-second creation timestamp; post a new comment in that case.`
      ].filter(Boolean).join("\n")
    );
    if (!request) throw new GitHubRequestError("Owner request was not acknowledged with a comment identity. Inspect the GitHub request and start a fresh run; the owner gate remains closed.");
    state = { ...state, pendingDecisionComment: request };
    await this.stateStore.save(state);

    if (!options.watch) return null;
    const gated = await this.waitForDecision(state, options);
    state = gated.state;
    return gated.answer ? this.recordOwnerDecision(state, gated.answer) : null;
  }

  private async recordOwnerDecision(state: RunState, answer: string): Promise<RunState> {
    if (!state.pendingDecision) throw new Error("Cannot record owner answer without a pending decision request.");
    const decision = {
      ...state.pendingDecision,
      answer,
      answeredAt: new Date().toISOString()
    };
    const updated: RunState = {
      ...state,
      state: state.execution ? "IMPLEMENTING" : "PLANNING",
      ownerDecisions: [...state.ownerDecisions, decision],
      pendingDecision: undefined,
      pendingDecisionComment: undefined,
      lastDecisionNearMiss: undefined,
      blockedReason: undefined,
      updatedAt: new Date().toISOString()
    };
    await this.stateStore.save(updated);
    return updated;
  }

  /**
   * Poll the owner gate through one shared inspection per observation
   * (issue #31). An accepted answer resolves immediately. Otherwise the
   * most recent rejected `/decision`-like reply is logged once per
   * observation and persisted as `lastDecisionNearMiss` (metadata only,
   * never body content) so `status` can distinguish "nothing seen" from
   * "seen but not accepted". Acceptance semantics are unchanged. State
   * writes happen only when the observed near-miss identity changes.
   */
  private async waitForDecision(state: RunState, options: RunnerOptions): Promise<{ answer: string | null; nearMiss: DecisionNearMiss | null; state: RunState }> {
    console.log(`Waiting for @${resolveDecisionOwner(this.config) ?? "the configured decisionOwner"} /decision reply on issue #${state.issueNumber}...`);
    const request = state.pendingDecisionComment;
    if (!request) throw new GitHubRequestError("Pending owner decision has no durable GitHub request identity (legacy or ambiguous comment write). Inspect the request and start a fresh run; implementation remains blocked.");
    // Reuse the durable request boundary, not local updatedAt or response time.
    // Keeping this bounded window stable avoids gaps, replay and clock-skew
    // guesses. One polling entry point avoids the duplicate resume/watch read.
    let current = state;
    while (true) {
      const inspection = await this.github.inspectDecision(state.issueNumber, request.createdAt, request.id);
      if (inspection.answer) return { answer: inspection.answer, nearMiss: null, state: current };
      if (inspection.nearMiss) {
        current = await this.persistDecisionNearMiss(current, inspection.nearMiss);
        if (options.watch) {
          console.log(formatDecisionNearMiss(inspection.nearMiss, resolveDecisionOwner(this.config) ?? "the configured decisionOwner"));
        }
        if (!options.watch) return { answer: null, nearMiss: inspection.nearMiss, state: current };
      } else if (!options.watch) {
        return { answer: null, nearMiss: null, state: current };
      }
      await sleep((options.pollSeconds ?? 30) * 1000);
    }
  }

  /**
   * Persist a near-miss observation only when its identity changes, so
   * repeated polls of an unchanged window log without churning the state
   * file. Identity is reason + author + comment id.
   */
  private async persistDecisionNearMiss(state: RunState, nearMiss: DecisionNearMiss): Promise<RunState> {
    if (sameDecisionNearMiss(state.lastDecisionNearMiss ?? null, nearMiss)) return state;
    const updated: RunState = {
      ...state,
      lastDecisionNearMiss: {
        reason: nearMiss.reason,
        author: nearMiss.author,
        ...(nearMiss.id !== undefined ? { commentId: nearMiss.id } : {}),
        observedAt: new Date().toISOString()
      },
      updatedAt: new Date().toISOString()
    };
    await this.stateStore.save(updated);
    return updated;
  }

  /**
   * Accept an owner-supplied public-history correction (issue #24).
   * Valid only when the saved run is BLOCKED on forbidden internal
   * attribution. The correction is validated with the same guard used
   * for publication, bounded to the durable string ceiling, and stored
   * as `correctedSummary` without touching SHAs, reviews or verification
   * evidence. The BLOCKED clearance below then retries finalization.
   * Misuse (wrong state, wrong blocker, empty/oversized/forbidden text,
   * or an unresolved rejected write) fails locally with no state mutation.
   */
  private async acceptCorrectedSummary(state: RunState, issue: Pick<GitHubIssue, "number">, correctedSummary: string): Promise<RunState> {
    void issue;
    if (state.state !== "BLOCKED") {
      throw new Error("--corrected-summary can only be used when the saved run is BLOCKED. The current state is " + state.state + ".");
    }
    if (state.rejectedWrite) {
      throw new Error("--corrected-summary cannot be combined with an unresolved rejected write. Reset the worktree to the pre-call SHA first, then resume without the flag or with a correction only for a public-history blocker.");
    }
    if (!isPublicHistoryBlocker(state.blockedReason)) {
      throw new Error("--corrected-summary can only be used for runs blocked on public-history content. Resolve the current blocker, then run resume.");
    }
    const value = correctedSummary.trim();
    if (!value) throw new Error("--corrected-summary requires a non-empty value.");
    if (Buffer.byteLength(value) > STATE_LIMITS.string) {
      throw new Error(`--corrected-summary exceeds ${STATE_LIMITS.string} bytes. Narrow the correction text.`);
    }
    try {
      assertPublicHistoryClean([value]);
    } catch (error) {
      throw new Error(`Corrected summary still contains forbidden internal attribution: ${errorMessage(error)} Rewrite the correction in product/implementation terms.`);
    }
    const updated = { ...state, correctedSummary: value, updatedAt: new Date().toISOString() };
    await this.stateStore.save(updated);
    return updated;
  }

  /**
   * Public-history input for changelog/PR builders (issue #24). The owner
   * correction, when present, replaces only the delivery summary; the
   * durable `execution` record (including the original summary) is kept
   * for audit and evidence boundaries are unchanged.
   */
  private executionForHistory(state: RunState): ExecutionResult {
    if (!state.execution) throw new Error("Finalization requires completed execution.");
    if (!state.correctedSummary) return state.execution;
    return { ...state.execution, summary: state.correctedSummary };
  }

  private commandOutputBound(): number {
    return this.config.commandLimits?.maxOutputBytes ?? defaultCommandLimits.maxOutputBytes;
  }

  private harnessTimeoutMs(): number {
    return this.config.harnessLimits?.timeoutMs ?? DEFAULT_HARNESS_TIMEOUT_MS;
  }

  private async block(state: RunState, issue: Pick<GitHubIssue, "number">, reason: string, options: { notify?: boolean } = {}): Promise<RunState> {    const blocked = await this.stateStore.transition({ ...state, blockedReason: reason }, "BLOCKED");
    // Bound the external diagnostic independently of the durable copy: the
    // saved state keeps up to STATE_LIMITS.string bytes, but the GitHub
    // comment is capped lower with an explicit marker so crafted headings,
    // paths or command output cannot be amplified into an oversized public
    // comment.
    if (options.notify !== false) {
      const external = boundBlockerForGitHub(reason).text;
      await this.github.comment(issue.number, `## Workflow blocked\n\n${external}\n\nResolve the blocker, then run \`resume\`.`);
    }
    return blocked;
  }

  /**
   * Capture-bounded changed-file read. The Git boundary caps filename output
   * (1 MiB anti-amplification ceiling); overflow maps to a concise content-free
   * BLOCKED handoff with a site-specific outcome and returns null so callers
   * stop without a file-boundary proof. Non-overflow errors propagate.
   */
  private async boundedChangedFiles(
    pin: GitPin,
    fromRef: string,
    toRef: string,
    issue: GitHubIssue,
    state: RunState,
    outcome: string,
  ): Promise<string[] | null> {
    try {
      return await this.git.changedFilesBetween(pin, fromRef, toRef);
    } catch (error) {
      if (error instanceof GitChangedFilesOverflowError) {
        await this.block(state, issue, changedFilesOverflowBlockReason(CHANGED_FILES_MAX_BYTES, outcome));
        return null;
      }
      throw error;
    }
  }

  /**
   * Reject untrustworthy write-capable harness output (oversized payload or
   * malformed/overflowing structured result) without guessing about the
   * worktree it may have modified. Identity is re-proved after the harness
   * window; when the tree changed (dirty files or a new commit), the blocker
   * persists a durable SHA boundary so resume enforces reset to the pre-call
   * HEAD (a clean tree alone never accepts a worker-created commit). The
   * rejected attempt is charged against the remediation budget so repeated
   * resumes cannot retry rejected remediation without limit. Diagnostics never
   * control the safety gate: resume enforces `state.rejectedWrite` directly.
   */
  private async blockOnRejectedWrite(
    state: RunState,
    issue: GitHubIssue,
    input: { stage: "implementation" | "remediation"; reason: string; headBefore: string | null }
  ): Promise<null> {
    const after = await this.requireWorktree(state, issue);
    if (!after) return null;
    const afterPin = worktreePin(after);
    const headAfter = await this.git.headSha(afterPin);
    const dirty = !(await this.git.isRepositoryClean(afterPin));
    const changed = input.headBefore === null || headAfter !== input.headBefore || dirty;
    let next = state;
    if (state.pendingRemediationSource === "review") {
      next = { ...next, reviewCycle: next.reviewCycle + 1 };
    } else if (state.pendingRemediationSource === "verification") {
      next = { ...next, verificationRemediationCycle: next.verificationRemediationCycle + 1 };
    }
    if (changed) {
      next = {
        ...next,
        rejectedWrite: { stage: input.stage, headBefore: input.headBefore, headAfter },
      };
      await this.block(
        next,
        issue,
        `The ${input.stage} process left uncommitted changes or a new commit but produced no trustworthy structured result. Refusing to guess whether the partial write is safe to resume. ` +
          `Rejection: ${input.reason} ` +
          `Retained ${(next.pendingRemediationFindings?.length ?? 0)} pending finding(s) for inspection. ` +
          `Inspect the worktree (git status/diff), reset to the pre-call HEAD ${input.headBefore ?? "unknown"} and clean untracked partial writes explicitly, then run resume. A clean tree alone does not accept a worker-created commit; cleaning also discards uncommitted implementation progress.`
      );
      return null;
    }
    next = { ...next, rejectedWrite: undefined };
    await this.block(next, issue, input.reason);
    return null;
  }

  private profile(role: ModelRole, state: RunState) {
    return resolveModelProfile(role, state.policy, this.config.modelPolicy);
  }

  private payloadLimits(): PayloadLimits {
    return resolvePayloadLimits(this.config.payloadLimits);
  }

  /**
   * Fail closed on oversized issue contracts. Policy parsing uses the complete
   * body, but no harness call or passing gate may proceed on a truncated
   * contract. Returns the blocked state after recording the handoff.
   */
  private async blockOnOversizedIssue(state: RunState, issue: GitHubIssue): Promise<RunState | null> {
    const reason = issuePayloadBlockReason(issue.body, this.payloadLimits());
    if (!reason) return null;
    await this.block(state, issue, reason);
    return (await this.stateStore.load()) ?? state;
  }

  private async withLock<T>(work: () => Promise<T>): Promise<T> {
    assertSupportedPlatform();
    const lock = new ActiveRunLock(this.stateStore.lockPath);
    await lock.acquire();
    const scope = new ExecutionScope();
    let interrupted!: () => void;
    const interruption = new Promise<void>((resolve) => { interrupted = resolve; });
    const cancel = (signal: NodeJS.Signals) => {
      process.exitCode = signal === "SIGINT" ? 130 : 143;
      scope.cancel();
      interrupted();
    };
    process.on("SIGINT", cancel);
    process.on("SIGTERM", cancel);
    const task = withinExecution(scope, async () => {
      try { const result = await work(); assertRunning(); return result; }
      catch (error) {
        if (error instanceof GitHubRequestError || error instanceof GitHubTruncatedError) {
          const state = await this.stateStore.load();
          if (state && !isFinished(state.state)) {
            await this.stateStore.save({ ...state, lastGitHubFailure: error.message });
          }
        }
        throw error;
      }
    });
    const settled = task.then(() => true, () => true);
    const outcome = await Promise.race([task, interruption.then(() => { throw new RunCancelledError(); })])
      .then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
    // No new adapter call or durable mutation can begin after this point.
    scope.cancel();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Settle budget must comfortably cover the bounded process termination
    // sequence (SIGTERM 1s + SIGKILL 1s in src/process.ts) plus post-exit
    // close/reap grace, with headroom for loaded CI schedulers. A timeout
    // here retains the lock rather than guessing, so patience is safe.
    const SHUTDOWN_SETTLE_MS = 5000;
    const clean = await Promise.race([
      Promise.all([settled, ...scope.processes].map((promise) => promise.catch(() => undefined))).then(() => true),
      new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), SHUTDOWN_SETTLE_MS); })
    ]);
    clearTimeout(timer);
    try {
      if (!clean || !scope.terminationConfirmed) throw new Error(`Shutdown could not be confirmed. Lock retained at ${lock.path}; inspect the process tree and last durable checkpoint before explicit recovery.`);
      await lock.release();
    } finally {
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
    }
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }
}

const defaultCommandLimits = { timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 };

function formatGitHubLimits(limits?: { perPage: number; maxPages: number; maxRetries: number; baseDelayMs: number }): string {
  const resolved = { ...DEFAULT_GITHUB_LIMITS, ...limits };
  return `${resolved.maxPages} pages x ${resolved.perPage} items, ${resolved.maxRetries} retries`;
}

function formatPayloadLimits(limits: PayloadLimits): string {
  return `issue ${limits.issueBodyBytes}B, diff ${limits.diffBytes}B, prompt ${limits.promptBytes}B, finding ${limits.findingBytes}B, decision ${limits.decisionBytes}B, status ${limits.statusBytes}B, history ${limits.publicHistoryBytes}B`;
}

function formatHarnessLimits(timeoutMs: number): string {
  return `timeout ${timeoutMs}ms`;
}

function branchName(issueNumber: number, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `issue/${issueNumber}-${slug}`;
}

/**
 * Near-miss identity for write-throttling
 * (issue #31). Compares reason + author + comment id only; timestamps and
 * body content never participate.
 */
function sameDecisionNearMiss(
  left: { reason: string; author: string; id?: number; commentId?: number } | null | undefined,
  right: { reason: string; author: string; id?: number; commentId?: number } | null | undefined
): boolean {
  if (!left || !right) return false;
  return left.reason === right.reason
    && left.author === right.author
    && (left.id ?? left.commentId) === (right.id ?? right.commentId);
}

function verificationFailures(result: RunState["verification"]): ReviewFinding[] {
  return (result?.checks ?? [])
    .filter((check) => !check.passed)
    .map((check) => ({
      severity: "BLOCKER" as const,
      title: `Verification failed: ${check.command}`,
      evidence: `${check.failure ?? "failed"}: ${check.output.slice(-4000) || "No command output"}`,
      requirement: "Configured repository verification must pass before review."
    }));
}

function findOutputOverflowCheck(result: RunState["verification"]): NonNullable<RunState["verification"]>["checks"][number] | undefined {
  return (result?.checks ?? []).find((check) => !check.passed && check.failure === "output-limit");
}

function verificationOutputOverflowReason(check: { command: string }, bound: number, context: string): string {
  return `${context} output exceeded the configured bound (${check.command}, bound ${bound} bytes, failure output-limit). The command may have passed, but its combined output did not fit commandLimits.maxOutputBytes so the process was stopped. Raise commandLimits.maxOutputBytes in workflow.yml to allow larger validation output, then run resume. No remediation was scheduled and no verification remediation cycle was consumed. Persisted output remains capped by the durable evidence bound with a truncation marker.`;
}

function requiredSpecialVerifications(
  state: RunState,
  issue: GitHubIssue,
  changedFiles: string[]
): SpecialVerificationKind[] {
  const result: SpecialVerificationKind[] = [];
  if (shouldVerify(state.policy.requirements.browserVerification, "browser", issue.body, changedFiles)) result.push("browser");
  if (shouldVerify(state.policy.requirements.migrationVerification, "migration", issue.body, changedFiles)) result.push("migration");
  if (shouldVerify(state.policy.requirements.externalServiceVerification, "external-service", issue.body, changedFiles)) result.push("external-service");
  return result;
}

function shouldVerify(
  mode: WorkflowRequirementMode,
  kind: SpecialVerificationKind,
  issueBody: string,
  changedFiles: string[]
): boolean {
  if (mode === "yes") return true;
  if (mode === "no" || mode === "unspecified") return false;

  if (kind === "migration") {
    return changedFiles.some((file) => /(^|\/)(migrations?|drizzle)(\/|$)|\.sql$/i.test(file));
  }
  if (kind === "browser") {
    return changedFiles.some((file) => /\.(tsx|jsx|css|scss)$/i.test(file) || /(^|\/)(app|pages|components)(\/|$)/i.test(file));
  }
  return /\b(provider|integration|webhook|external service|api)\b/i.test(issueBody) &&
    changedFiles.some((file) => /provider|adapter|integration|webhook|client/i.test(file));
}

function modelRoleForVerification(kind: SpecialVerificationKind): ModelRole {
  if (kind === "browser") return "browser-verification";
  if (kind === "migration") return "migration-verification";
  return "external-service-verification";
}

function currentFindings(state: RunState, sha: string): ReviewFinding[] {
  return [
    ...state.reviews.filter((record) => record.commitSha === sha).flatMap((record) => record.result.findings),
    ...state.specialVerifications.filter((record) => record.commitSha === sha).flatMap((record) => record.result.findings)
  ];
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function isFinished(state: RunState["state"]): boolean {
  return ["READY_TO_MERGE", "COMPLETED", "FAILED", "CANCELLED"].includes(state);
}

function isAmbiguousWriteBlocker(state: RunState): boolean {
  return /uncommitted changes|partial write|ambiguous/i.test(state.blockedReason ?? "");
}

/**
 * Finalization-ready evidence (issue #24): plan plus completed execution
 * and a reviewed implementation. Runs blocked with this evidence return
 * to FINALIZING on resume instead of re-running harness stages.
 */
function isFinalizationReady(state: RunState): boolean {
  return !!state.plan
    && state.execution?.status === "COMPLETED"
    && !!state.implementationSha
    && !!state.verification
    && !!state.reviewedSha;
}

function isPublicHistoryBlocker(blockedReason: string | undefined): boolean {
  return /forbidden internal attribution|public history/i.test(blockedReason ?? "");
}

/**
 * Record-content failures from finalization record preparation,
 * application, validation, or PR-body assembly (issue #24). Matched on
 * diagnostic wording so the safety net in finalize() catches the same
 * inputs the explicit call-site handlers cover. Git/IO/transient GitHub
 * errors are not record-content errors and keep their existing paths.
 */
function isRecordContentError(error: unknown): boolean {
  const message = errorMessage(error);
  return /forbidden internal attribution|backlog row for #\d+ not found|finalization record|recovered finalization|expected validated record update|expected generated backlog/i.test(message);
}

/**
 * Actionable BLOCKED reason for a finalization record-content failure.
 * Names the specific cause (attribution label or missing backlog row)
 * and the next owner action, and records the preserved reviewed SHA so
 * resume can retry the same evidence (issue #24).
 */
function finalizationRecordBlockReason(error: unknown, reviewedSha: string | undefined): string {
  const message = errorMessage(error);
  const shaNote = reviewedSha ? ` Reviewed SHA ${reviewedSha} is preserved with its review and verification evidence; no new harness call is needed to recover.` : "";
  if (/forbidden internal attribution/i.test(message)) {
    return `Finalization blocked on public-history content: ${message}${shaNote} If the attribution is in the issue title, rename the issue. If it is in the implementation summary, resume with --corrected-summary "..." rewritten in product/implementation terms.`;
  }
  const backlogRow = message.match(/backlog row for #\d+ not found/i);
  if (backlogRow) {
    return `Finalization blocked: ${message}${shaNote} Restore the missing "- [ ] #N — ..." backlog row for the issue, then run resume.`;
  }
  return `Finalization record preparation failed: ${message}${shaNote} Resolve the cause, then run resume.`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Harness output failures: overflow, malformed JSON, or structured-validation failure. */
function isHarnessOutputFailure(error: unknown): error is HarnessOutputOverflowError | HarnessOutputParseError | ZodError {
  return error instanceof HarnessOutputOverflowError || error instanceof HarnessOutputParseError || error instanceof ZodError;
}

/**
 * Missing/unreadable harness output files, classified at the read boundary
 * only. Plain BLOCKED recovery (owner-accepted exception to ambiguous-write
 * handling): the runner must not infer partial writes from a missing result,
 * nor catch arbitrary ENOENT/permission failures from the harness executable
 * or working directory.
 */
function isHarnessOutputMissing(error: unknown): error is HarnessOutputMissingError {
  return error instanceof HarnessOutputMissingError;
}

/**
 * Harness timeout (#27): the worker exceeded its time bound. No result was
 * accepted and no gate was passed. Read-only stages block cleanly;
 * write-capable stages route through the rejected-write path with the
 * durable pre-call SHA boundary. Never auto-retried.
 */
function isHarnessTimeout(error: unknown): error is HarnessTimeoutError {
  return error instanceof HarnessTimeoutError;
}
