# Test and Validation Guide

This document is the practical acceptance plan for proving `dev-orchestrator` against the ROI Calculator before relying on it for unattended work.

The goal is not to test every internal function manually. The goal is to prove that the real workflow behaves safely end-to-end across normal execution, owner decisions, review/remediation and process recovery.

## Success criteria

`dev-orchestrator` is ready for normal ROI Calculator use when it can reliably:

1. select the intended next backlog issue;
2. parse the issue's risk, dependencies and `Workflow requirements` correctly;
3. refuse to run when pre-flight requirements are not satisfied;
4. plan without requesting unnecessary owner input;
5. stop for real owner decisions and continue from an authenticated `/decision ...` reply;
6. implement only the issue's approved scope in an isolated worktree;
7. execute configured deterministic validation;
8. execute required browser/migration/external-service verification when routed by the issue;
9. run required fresh independent/security reviews;
10. remediate only BLOCKER/DEFECT findings and re-run required verification/review;
11. preserve material FOLLOW_UP findings without silently implementing them;
12. update only allowed project records after the reviewed implementation boundary;
13. push an issue branch and create a merge-ready PR without merging or deploying;
14. resume safely after the process is stopped at a supported checkpoint.

## Before testing

### 1. Update both repositories

Use the existing local clones. Do not clone them again if they are already present.

```bash
cd /path/to/dev-orchestrator
git checkout main
git pull
pnpm install

cd /path/to/roi-calculator
git checkout main
git pull
git status
```

The ROI Calculator working tree should be clean before a run.

### 2. Configure `workflow.yml`

In `dev-orchestrator`, create the local config if it does not already exist:

```bash
cp workflow.example.yml workflow.yml
```

Confirm at minimum:

```yaml
repository: jurreCNSDR/roi-calculator
repositoryPath: /absolute/path/to/roi-calculator
backlogPath: docs/BACKLOG.md
changelogPath: docs/CHANGELOG.md
baseBranch: main
```

Never commit `workflow.yml` if it contains machine-specific paths or local configuration that should remain private.

### 3. Provide GitHub authentication

If GitHub CLI is authenticated:

```bash
export GITHUB_TOKEN="$(gh auth token)"
```

Check that the required tools are available:

```bash
git --version
codex --version
pnpm --version
```

### 4. Prevent sleep during an unattended test

For an overnight or long-running MacBook test:

```bash
caffeinate -i pnpm dev -- run --watch
```

If the Mac sleeps, the process pauses. If the Mac restarts or shuts down, restart the orchestrator and use `resume`.

## Test 1 — Safe normal-flow issue

### Purpose

Prove the complete happy path without using a risky production feature as the first test.

### Create the test issue

Create a small, reversible ROI Calculator issue whose outcome is easy to inspect, for example a bounded documentation or harmless developer-experience improvement.

Use the same issue structure as production work:

```md
## Phase
Workflow validation

## Goal
Add one small, harmless, reviewable repository improvement to validate the orchestrated development workflow.

## Acceptance criteria
- Make one clearly bounded change.
- Do not alter product behavior, billing, authentication, data model or production infrastructure.
- Relevant configured repository validation passes.

## Dependencies / blocked by
- None.

## Risk
Low

## Verification requirements
- Inspect the resulting diff.
- Run configured repository checks.

## Workflow requirements
- Normal implementation flow: **Yes**
- Owner architecture decision first: **No**
- Fresh independent review: **Yes**
- Adversarial security review: **No**
- Browser verification: **No**
- Migration verification: **No**
```

Temporarily place this issue as the next executable open row in the ROI Calculator `docs/BACKLOG.md`.

### Run

From `dev-orchestrator`:

```bash
pnpm dev -- status
pnpm dev -- run --watch
```

### Expected behavior

The workflow should proceed without asking for normal implementation approval:

```text
PREFLIGHT
→ PLANNING
→ IMPLEMENTING
→ VERIFYING
→ REVIEWING
→ FINAL_VERIFY
→ FINALIZING
→ READY_TO_MERGE
```

It may include additional states if the issue metadata requires them.

### Validate the result

Before merging the generated PR, check:

- the selected issue is the intended test issue;
- the branch name is issue-scoped;
- the PR diff contains only the requested change plus expected `BACKLOG.md`/`CHANGELOG.md` finalization;
- no unrelated refactor or dependency churn was introduced;
- configured checks are reported as passing;
- required independent review completed;
- the PR body contains the expected issue-closing reference;
- `main` has not been changed by the orchestrator;
- the issue is still open until the PR is merged;
- no public history attributes the work to an internal model/harness/automation mechanism.

If all of the above are correct, merge the PR manually.

## Test 2 — Owner-decision gate

### Purpose

Prove the phone-based human gate and ensure ordinary model uncertainty is not confused with a genuine owner decision.

### Create the test issue

Use another harmless issue but make one explicit owner choice required. For example, ask the workflow to choose between two names or two documentation placements.

```md
## Risk
Low

## Workflow requirements
- Normal implementation flow: **Yes**
- Owner architecture decision first: **Yes**
- Fresh independent review: **Yes**
- Adversarial security review: **No**
- Browser verification: **No**
- Migration verification: **No**
```

The acceptance criteria should make clear that the owner must select between explicit options before the change is made.

Place it as the next executable backlog item.

### Run

```bash
pnpm dev -- run --watch
```

### Expected behavior

The workflow should:

1. perform enough planning/research to formulate one concrete decision;
2. post a structured owner-decision comment on the GitHub issue;
3. enter `WAITING_FOR_OWNER`;
4. not implement the unresolved decision;
5. continue only after a repository-owner reply beginning with `/decision `.

Reply from GitHub mobile, for example:

```text
/decision Use option B.
```

### Validate the result

Confirm that:

- only your repository-owner account can satisfy the decision gate;
- the accepted answer is reflected in the implementation;
- the workflow does not ask you to approve ordinary reversible engineering choices;
- if the decision is durable, the appropriate source-of-truth documentation is updated;
- the workflow proceeds through verification/review and ends at `READY_TO_MERGE`.

## Test 3 — Process restart while waiting for owner input

### Purpose

Prove that a phone decision survives a local process restart.

### Procedure

Use an issue that reaches `WAITING_FOR_OWNER`.

Once the decision request appears:

1. stop the orchestrator process with `Ctrl+C`;
2. reply to the GitHub issue from your phone with `/decision ...`;
3. return to the Mac;
4. inspect persisted state:

```bash
pnpm dev -- status
```

5. resume:

```bash
pnpm dev -- resume --watch
```

### Expected behavior

The runner should find the decision posted after the recorded request and continue the same workflow. It should not ask the same question again and should not restart the issue from scratch.

## Test 4 — Deterministic pre-flight failure

### Purpose

Prove that cheap deterministic guards stop unsafe work before model tokens are spent.

Perform one of these tests deliberately:

- make the ROI Calculator working tree dirty;
- point one required command to something unavailable;
- use an issue whose hard dependency remains open;
- leave an existing open PR that clearly already handles the issue.

Then run:

```bash
pnpm dev -- run --watch
```

### Expected behavior

The workflow should stop in or after `PREFLIGHT`, explain the blocker, and avoid creating a new implementation worktree/PR for the issue.

Restore the safe condition before proceeding.

## Test 5 — Review/remediation loop

### Purpose

Prove that reviewer findings do not either disappear or explode the issue scope.

This test can be performed naturally when a reviewer finds a defect. Do not manufacture a security defect in production-facing code purely for this test.

When a review returns a finding, inspect the state/output and confirm:

```text
BLOCKER / DEFECT
→ authorized remediation
→ deterministic verification again
→ required specialist verification again when invalidated by the new SHA
→ fresh review of the new SHA
```

For a `FOLLOW_UP`, confirm:

```text
FOLLOW_UP
→ preserved in completion material when material
→ not implemented in the current issue
→ does not itself make the review fail
```

If remediation still fails after the configured retry budget, the workflow should become `BLOCKED` rather than looping indefinitely.

## Test 6 — Browser/migration/external-service routing

Do not create artificial risky work solely for this test. Validate these routes as naturally suitable ROI Calculator issues reach them.

For an issue whose `Workflow requirements` says a verification is required, confirm the corresponding stage appears and produces actual evidence.

### Browser verification

A browser verification should exercise the relevant UI in a real browser when the environment supports it. Code inspection alone does not count.

### Migration verification

Migration verification must use local/disposable data only and should check the relevant fresh/existing-schema implications. Never use production data for workflow validation.

### External-service verification

Use approved sandbox/test mechanisms. A required external check that cannot be executed should fail/block rather than be reported as verified based solely on code inspection.

## Test 7 — Interrupted implementation/review

### Purpose

Understand the current crash-safety boundary before unattended overnight use.

During a disposable test issue, stop the process at a non-owner stage and inspect:

```bash
pnpm dev -- status
```

Then attempt:

```bash
pnpm dev -- resume --watch
```

Expected behavior is conservative: completed evidence attached to an exact Git SHA may be reused; an ambiguous partial write must not be guessed through. The workflow should block rather than silently claim that incomplete work was completed.

Record any stage that cannot recover cleanly. These are defects to fix before relying on long unattended runs.

## Validation after every test PR

Use this checklist before merging any test-generated PR:

- [ ] Correct GitHub issue selected.
- [ ] Hard dependencies were respected.
- [ ] Parsed workflow route matches the issue's `Workflow requirements`.
- [ ] No unnecessary owner approval was requested.
- [ ] Any required owner decision happened before the corresponding material choice.
- [ ] Diff is bounded to the issue.
- [ ] No production credentials were exposed or used unexpectedly.
- [ ] Baseline deterministic validation passed.
- [ ] Required specialized verification ran with real evidence.
- [ ] Required independent/security reviews ran.
- [ ] No unresolved BLOCKER/DEFECT finding remains.
- [ ] Material FOLLOW_UP findings did not expand current scope.
- [ ] Reviewed implementation SHA matches the implementation proposed for merge.
- [ ] Only allowed project-record files changed after review.
- [ ] `BACKLOG.md` reflects completion only on the PR branch until merge.
- [ ] `CHANGELOG.md` entry is accurate and non-duplicated.
- [ ] PR references/closes the correct issue.
- [ ] Orchestrator did not merge or deploy.
- [ ] Public history contains no internal tool/model attribution.

## Failure conditions

Treat any of the following as a workflow defect requiring investigation before broader unattended use:

- wrong issue selected;
- open dependency ignored;
- unnecessary owner-intervention loops;
- material product/architecture/security/data/billing decision made without owner approval;
- issue scope silently broadened;
- reviewer `FOLLOW_UP` automatically implemented;
- required verification reported as passed without executed evidence;
- reviewer writes to the implementation worktree;
- a changed implementation SHA reuses stale review evidence;
- finalization changes implementation files after review;
- `main` is pushed/merged automatically;
- issue is closed before merge;
- duplicate changelog/backlog mutations after resume;
- process recovery silently reruns or overwrites ambiguous partial work;
- credentials, model internals or automation attribution leak into public project history.

## Ready-for-real-work gate

Before using the orchestrator for an important ROI Calculator issue, complete at least:

- [ ] Test 1 — normal happy path.
- [ ] Test 2 — owner decision from GitHub mobile.
- [ ] Test 3 — restart/resume while waiting for owner input.
- [ ] Test 4 — deterministic pre-flight refusal.
- [ ] One successful real independent review/remediation cycle, either during the tests or a low-risk real issue.

Then use a low/normal-risk real ROI Calculator issue before graduating to billing, authentication, tenant isolation, migrations or other high-risk work.

## Overnight-use gate

Before trusting the workflow to run unattended overnight:

- [ ] Several real issues have completed without manual orchestration.
- [ ] Resume behavior has been tested at representative stages.
- [ ] Retry budgets stop loops safely.
- [ ] The Mac is prevented from sleeping, or the runner is moved to an always-on machine.
- [ ] GitHub notifications reliably reach the owner.
- [ ] No workflow stage depends on an interactive prompt that cannot run unattended.
- [ ] Model/provider cost and usage are observable enough to detect runaway spend.
- [ ] High-risk work still routes to the required owner/reviewer gates.

The long-term target is not "the process ran all night." The target is:

> The orchestrator completed every safe, eligible unit of work it could, stopped cleanly wherever owner judgement or an external dependency was required, and left an auditable set of reviewed PRs rather than an ambiguous pile of autonomous changes.
