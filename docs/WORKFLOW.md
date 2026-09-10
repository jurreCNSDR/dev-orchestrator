# Workflow

## Operating principle

Automate execution and ceremony; interrupt the owner only when owner judgement is actually required.

The target repository remains the source of truth:

- `docs/BACKLOG.md` defines intended execution order.
- The GitHub issue defines the outcome, acceptance criteria, verification requirements and execution routing.
- `AGENTS.md` and durable project docs define persistent product/architecture/security/data constraints.
- The orchestrator enforces the workflow and publication boundary.
- A coding/review model never decides that its own work may be merged.

A plan is not itself an approval gate.

## Workflow requirements are authoritative routing metadata

Each issue may contain a `## Workflow requirements` section. The orchestrator parses it before planning and uses it to construct the execution graph.

Supported fields:

```md
## Workflow requirements
- Normal implementation flow: Yes
- Owner decision first: No
- Fresh independent review: Yes
- Adversarial security review: No
- Browser verification: No
- Migration verification: No
- External service verification: No
- Production credentials required: No
- Owner merge required: Yes
```

Compatibility aliases such as `Owner architecture decision first` are accepted.

Browser, migration and external-service verification support `Yes`, `No` and conditional wording such as `No unless ...`. Conditional gates are resolved from the actual changed files and issue context after implementation.

The issue section answers **how this issue must be executed**. Acceptance criteria answer **what must become true**. Do not merge those concerns.

## Optimized execution graph

```text
BACKLOG
  ↓
select next item
  ↓
PREFLIGHT (deterministic; no model)
  ├─ issue open?
  ├─ dependencies closed?
  ├─ no existing PR already handling it?
  ├─ base repository clean?
  ├─ required environment present?
  └─ required local tools available?
  ↓
parse Workflow requirements + risk
  ↓
PLAN
  ├─ owner decision first? → investigate/options → OWNER
  ├─ newly discovered material decision? → OWNER
  └─ otherwise continue automatically
  ↓
IMPLEMENT
  ├─ ordinary reversible ambiguity → resolve autonomously
  ├─ material new decision → OWNER
  ├─ material scope expansion → OWNER
  └─ external prerequisite missing → BLOCKED
  ↓
BASELINE VERIFY
  ├─ focused remediation when failure is attributable to the change
  └─ bounded verification retry budget
  ↓
checkpoint implementation commit
  ↓
SPECIAL VERIFICATION (only when routed)
  ├─ browser
  ├─ migration
  └─ external service
  ↓
FRESH REVIEW (only when routed)
  ├─ independent implementation review
  └─ separate adversarial security review
  ↓
actionable BLOCKER/DEFECT?
  ├─ yes → remediate → baseline verify → checkpoint → special verify → all required reviews again
  └─ no
       ↓
FINAL deterministic verification
       ↓
assert HEAD == exact reviewed SHA
       ↓
FINALIZE records only
  ├─ mark BACKLOG row complete
  └─ insert CHANGELOG entry
       ↓
finalization commit (only allowed project-record files)
       ↓
push issue branch
       ↓
create/reuse merge-ready PR
       ↓
READY_TO_MERGE
```

## Owner decision hierarchy

The workflow uses this order:

1. **Known gate from the issue.** If `Owner decision first: Yes`, planning must formulate the concrete decision before implementation.
2. **Existing durable decisions.** The planner must inspect the repository before asking. A decision already recorded in source-of-truth docs must not be re-asked.
3. **Newly discovered material decision.** Planning, implementation or remediation may stop if a material unresolved product, architecture, security, data, billing, infrastructure, scope or irreversible choice appears.
4. **Ordinary implementation choice.** Reversible engineering ambiguity does not involve the owner.

Owner interaction is management by exception, not plan approval.

## Phone decision contract

When input is required, the orchestrator posts a GitHub issue comment containing:

- category
- whether the decision is issue-only or durable
- one concrete question
- a recommendation
- options where useful
- durable files that should record the answer where applicable

Only a `/decision <answer>` comment authored by the repository-owner account is accepted.

Decision lookup is anchored to the latest owner-authored `Owner decision required` comment so process restarts do not lose a phone reply because of local timestamp drift.

Durable owner decisions must be reflected in the indicated repository source of truth during implementation; GitHub comments are not durable architecture memory by themselves.

## Scope-change contract

A coding session may discover adjacent work, but it may not silently expand the issue.

```text
discovery
  ↓
necessary for current acceptance criteria?
  ├─ no → FOLLOW_UP
  └─ yes
      ↓
materially changes issue/product/architecture scope?
      ├─ no → smallest in-scope implementation
      └─ yes → NEEDS_OWNER (category: scope)
```

A material scope change should be approved and reflected in the issue/durable docs before it becomes authorized implementation.

## Verification contract

A completion claim is not evidence.

### Baseline deterministic verification

Repository-configured commands run as processes and their exit codes are authoritative. Typical commands are lint, typecheck, tests and build.

### Issue-specific verification

The planner derives a concise verification plan from:

- acceptance criteria
- the issue's `Verification requirements`
- the issue's `Workflow requirements`

This plan does not replace deterministic commands; it identifies issue-specific evidence that must exist.

### Browser verification

When required, exercise the real application rather than inferring behavior from source code. Relevant checks may include happy/error/loading/validation states, mobile/desktop behavior, console errors and failed network requests.

### Migration verification

When required, use an appropriate disposable/local database and verify relevant fresh/repeated migration behavior, backward compatibility, constraints and schema drift. Production data is never used by this gate.

### External-service verification

Use the safest approved non-production mechanism available. Production credentials/mutations remain outside autonomous V1 execution.

Verification sessions may create ignored caches/test artifacts but must not leave tracked or unignored worktree changes.

## Review contract

Review is routed by the issue, not performed mechanically for every trivial change.

Required reviews use fresh sessions and receive the issue, durable repository context, actual code, exact diff and verification evidence. They do not receive the implementer's chain of reasoning or persuasive completion narrative.

Findings are classified as:

- `BLOCKER` — security/data correctness, failed acceptance criterion, broken required verification or another defect preventing completion.
- `DEFECT` — demonstrable implementation error within the issue scope.
- `FOLLOW_UP` — improvement, refactor, speculative concern or adjacent work outside scope.

Only `BLOCKER` and `DEFECT` authorize automatic remediation. `FOLLOW_UP` never creates scope inside the current issue. A follow-up is marked `material` only when it is important enough to preserve in later project planning.

The independent reviewer must also inspect diff hygiene: unrelated refactors, dependency churn or speculative abstractions are defects when they materially broaden the change.

A separate adversarial security review is executed when the issue requires it; it is not folded into the normal reviewer merely to save a call.

## Retry budgets

Retrying is stage-specific rather than a generic infinite loop.

Defaults:

- baseline/special verification remediation: **1**
- independent/security review remediation cycles: **2**

After a budget is exhausted, the run becomes `BLOCKED` and owner attention is required.

Transient infrastructure/API retries should eventually use separate bounded backoff rules; they should not consume code-remediation budgets.

## Evidence and resumability

Important evidence is persisted in the run state:

- parsed issue policy
- plan and verification plan
- owner decisions
- implementation result
- deterministic verification output
- special-verification results
- independent/security review results
- remediation context
- exact Git SHAs associated with verification/review
- PR information

Verification/review evidence may only be reused for the exact commit SHA it evaluated. If code changes, required verification and review run again.

If a write-capable session crashes with uncommitted changes but no completed structured result, the workflow blocks rather than guessing that the partial implementation is safe.

V1 persists a single active run in an atomic local JSON state file. SQLite/Postgres becomes justified only when concurrent/multi-repository workers are introduced.

## Pre-flight and blocked vs failed

`BLOCKED` means progress requires a resolvable external condition or owner action, for example:

- open dependency
- missing environment/tool
- production credential boundary
- exhausted review/remediation budget
- ambiguous interrupted write stage

`FAILED` is reserved for an unrecoverable workflow/software failure. A blocked run remains resumable after the blocker is resolved.

## Exact review boundary

The code proposed for merge must be the code that was reviewed.

Implementation/remediation creates a checkpoint commit. Required verification/review is associated with that SHA. Before finalization, the orchestrator asserts that `HEAD` still equals the reviewed SHA.

After that point, only configured project-record files such as `docs/BACKLOG.md` and `docs/CHANGELOG.md` may change. Any other finalization diff blocks publication.

## Completion boundary

V1 completion means **merge-ready**, not merged.

Before `READY_TO_MERGE`:

- issue acceptance criteria are satisfied
- required deterministic and specialized verification passes
- all issue-routed reviews pass
- no unresolved `BLOCKER`/`DEFECT` remains
- the reviewed implementation SHA is unchanged
- finalization changed only authorized project-record files
- the branch is pushed and represented by a PR

The owner merges from GitHub for now.

## Public-history hygiene

Commit messages, changelog entries, issue comments and PR descriptions describe observable work and evidence. They must not mention internal coding tools, models, agents or the automation mechanism.
