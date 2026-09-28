# Dev Orchestrator — Architecture

_Status: v0.0.1 architecture contract_

## 1. Architectural goal

Dev Orchestrator is a small standalone control plane around replaceable coding harnesses.

It should make one issue-driven development loop reliable before adding broader automation.

The key separation is:

```text
target repository / GitHub issue
          ↓
Dev Orchestrator control plane
          ↓
coding harness adapter
          ↓
model/provider
```

The orchestrator owns workflow semantics, state, authority, verification/review gates and publication. The coding harness owns execution inside the approved scope.

### Long-term operating direction

v0.0.1 starts from implementation-ready GitHub work, but the intended product boundary is broader:

```text
owner product/design intent
        ↓
approved backlog / executable issues
        ↓
Dev Orchestrator control plane
        ↓
plan → implement → verify → review → remediate
        ↓
verified merge-ready software
        ↓
owner accepts consequential decisions and merge/release
```

The owner should be able to work mainly at the product/design layer while the orchestrator absorbs routine engineering execution. Higher-level decomposition may be added later, but it must preserve owner authority over scope, roadmap and material UX/product decisions.

Unattended operation is also a target capability: the control plane should eventually be able to continue safely while the owner is away, surface progress and material decisions through GitHub-friendly control surfaces, and stop conservatively when human authority is required.

---

## 2. v0.0.1 constraints

v0.0.1 deliberately supports:

- one configured target repository;
- one active issue/run at a time;
- GitHub issues/backlog as the work source;
- local CLI operation;
- Codex CLI as the only real coding harness;
- local JSON state persistence;
- isolated Git worktree/branch per issue;
- deterministic shell verification;
- optional special verification;
- fresh independent/security review when policy requires it;
- bounded remediation;
- GitHub owner decisions;
- merge-ready PR publication;
- owner merge.

v0.0.1 deliberately does **not** require:

- a web UI;
- a daemon/service;
- Postgres/Redis;
- multiple simultaneous runs;
- OpenCode/Claude Code integrations;
- direct model API/OpenRouter execution;
- automatic provider failover;
- cost accounting;
- auto-merge;
- deployment;
- production credentials;
- multi-repository scheduling.

Do not introduce infrastructure for these deferred concerns before a real issue requires it.

---

## 3. Source-of-truth hierarchy

### Target repository

The target repository is authoritative for the product being changed.

Relevant durable inputs may include:

- `AGENTS.md`;
- `docs/PRODUCT.md`;
- architecture/security/design/data docs where present;
- `docs/BACKLOG.md`;
- tests and existing implementation;
- durable decision records.

### GitHub issue

A GitHub issue is the bounded unit of work.

It provides:

- goal;
- task-specific context;
- acceptance criteria;
- out-of-scope boundaries;
- hard dependencies;
- risk;
- verification requirements;
- workflow overrides where needed.

### Dev Orchestrator local state

The state file records execution progress/evidence. It is operational state, not product truth.

If durable product/architecture policy changes, that change belongs in the target repository and requires owner authority.

---

## 4. Main components

### CLI

`src/cli.ts` is the primary operator surface. GitHub remains the primary remote review/decision surface; the long-term design should make routine status and owner gates usable from GitHub/GitHub Mobile without requiring a custom dashboard.

v0.0.1 jobs:

```text
refine <issue>
run <issue>
run --backlog
status
resume
```

Exact argument syntax may differ, but these responsibilities stay distinct.

The CLI should remain thin: parse operator intent, load configuration/state and invoke the control-plane services.

### Configuration

`workflow.yml` is local/machine/repository configuration.

It may define:

- target repository identity/path;
- backlog/changelog paths;
- base branch;
- deterministic verification commands;
- preflight requirements;
- retry budgets;
- repository-level workflow defaults;
- current harness/model bindings.

Secrets do not belong in this file.

Configuration can authorize an action at most; runtime evidence may still make the orchestrator choose to stop.

### Backlog adapter

`src/backlog.ts` reads the target repository's canonical execution sequence.

Backlog order is relevant only for backlog mode. Explicit `run <issue>` does not bypass the selected issue's hard dependency/preflight checks.

### GitHub adapter

`src/github.ts` owns GitHub API interaction such as:

- fetching issues;
- updating/refining an issue after explicit approval;
- owner-decision comments;
- dependency/PR checks where relevant;
- creating/reusing pull requests.

GitHub is an adapter/control surface, not the workflow engine.

GitHub reads use bounded pagination (`githubLimits`, default 3 × 100 items,
plus at most one full existence-probe page). Incomplete no-match results fail
closed. PR preflight retains broad issue-reference conflict detection;
publication reuse additionally requires the run's exact head repository/ref
and configured base repository/ref. Publication reconciliation scans the full
bounded window for that exact target before reporting a misleading-reference
conflict; a misleading reference never authorizes reuse. Finalization always reads fresh PR state;
preflight absence is never cached across that boundary. Resume/watch uses one
polling entry point, and preflight fetches each dependency at most once.

Read retries are bounded (default three retries), cancellation-aware, and respect
GitHub retry/reset headers. Each request has a 30-second abort deadline; cumulative
backoff is capped at 60 seconds per operation. A longer server cooldown stops
with a retry-later diagnostic rather than retrying early. Mutations are attempted
once: an ambiguous POST/PATCH is never blindly replayed. PR creation recovery
reconciles before creating again. Exhausted GitHub errors retain their stage and
are saved as a bounded, sanitized `lastGitHubFailure` visible in status; preflight
PR lookup failures appear in its blocker. Raw response bodies/headers are not
persisted in these diagnostics.

### Workflow policy compiler

Issue metadata + repository defaults + observed context produce an effective execution policy.

Rules:

- explicit safety requirements cannot be silently weakened;
- inference may make execution stricter when risk/context warrants it;
- missing metadata resolves conservatively;
- the effective policy should be inspectable before write-capable work.

The effective policy contains the supported `WorkflowRequirements`, configured
baseline validation commands, risk/dependencies, and per-requirement provenance.
Provenance distinguishes `repository-default`, `issue-override`, `inferred`, and
`conservative-default`. Issue metadata and changed-work inference are monotonic:
they may add gates but cannot weaken repository safety defaults.

`normalImplementationFlow` is the documented exception to the monotonic floor
(owner decision, issue #29). An issue body may override the repository default
in both directions (`true` ↔ `false`), with provenance `issue-override`.

It is a work-type selector, not a safety gate: `true` selects normal feature
implementation prompts while `false` selects research/decision prompts with
post-decision writes limited to accepted ADR/docs/proof obligations
(`src/prompts.ts`). It does not bypass deterministic verification, required
independent/security review, special verification, or owner merge. Scope hygiene
and fresh review still enforce the issue contract, and the high-risk
model-budget difference (`src/model-policy.ts`) is a cost choice, not a safety
bypass. Removing the exception would prevent a research-default repository from
running a legitimate normal implementation issue via issue text alone.

Consistent consequences: `findWorkflowPolicyWeakenings` excludes the key, and
`mergePolicyFloor` adopts the latest issue value for the key on resume rather
than holding the saved floor.

### State store

v0.0.1 uses one atomic local JSON state file under `.dev-orchestrator/`.

The configured state file has a sibling OS lock (`run.json.lock`). `run`,
`run --backlog`, and `resume` acquire it before issue/backlog reads that can
lead to mutations and hold it for the process-owned workflow. The lock is
created exclusively and contains PID, start time, OS hostname and an ownership
token. Acquisition, release and recovery are serialized by an exclusive sibling
`.lock.guard`; a crashed guard requires manual inspection/removal after stopping
all workflow/recovery processes. Release validates the token and file identity.
The active lock is never
reclaimed automatically: inspect the metadata and remove it only through the
explicit `recover-lock --confirm` owner action after confirming that process is
gone, including descendants. Live local owners are refused. Empty/corrupt locks
remain visible and support explicit recovery; unreadable locks block. A contender
performs no GitHub, harness, worktree or state mutation.

Execution supports macOS/Linux. SIGINT/SIGTERM cancels scheduling, interrupts
polling, and terminates supervised command/Git/harness process groups, allowing
one second after SIGTERM and one second after SIGKILL. The lock is released only
after work settles and termination is confirmed. Otherwise it is retained with
the last durable checkpoint. In-flight external actions can be ambiguous and must
use the existing recovery/reconciliation path; interruption creates no success
evidence. Process groups do not sandbox scripts that deliberately escape them.

New state records use local schema version 1. Loads reject malformed,
unversioned, incompatible, structurally invalid, or oversized records; such a
run is an actionable recovery/blocker condition and is never treated as
completed. Saves use uniquely-created `0600` temporary files, sync contents,
and atomically replace the target. Evidence and collection limits prevent a
single record from becoming an unbounded log; safe evidence fields are marked
when truncated. Reads require a regular, non-symlink file and consume at most
1 MiB plus one detection byte. Limits are 1 MiB serialized state, 16,000 UTF-8
bytes per ordinary string, 256 KiB per command output, 100 collection entries,
and 20 decision options/record destinations. Commands/argv, policy, paths and
owner decisions are never truncated. Prompt, diff and workflow-evidence
payloads have additional configured ceilings (`payloadLimits` in
`workflow.yml`, defaults in `src/payloads.ts`): 32 KiB issue contracts,
128 KiB diffs, 256 KiB assembled prompts, 16 KiB finding/decision fields,
8 KiB status output and 4 KiB public-history summaries. Finding/decision
acceptance is clamped to the durable 16 KiB per-string ceiling, so validated
harness output always survives persistence untruncated. Policy parsing uses
the complete issue body; bounding applies to prompt construction, durable
evidence and operator/public output. Harness output files are read bounded
(1 MiB) before parsing, and stage schemas enforce the durable string and
collection ceilings. Publication states require passing evidence
matching the implementation SHA, applicable review/special gates and complete
execution; merge-ready/completed states also require final SHA and PR metadata.
Conditional special-verification gate selection is persisted. Decision consumption
and blocker creation are single durable updates. Saves sync the parent directory
where supported after replacement. Pre-rename failure preserves the prior state;
post-rename failure may leave the complete new checkpoint and requires inspection.

Persist meaningful execution facts such as:

- repository/issue;
- current state;
- effective policy;
- branch/worktree;
- plan;
- owner decisions;
- execution result;
- verification results;
- review/special-verification records;
- remediation state;
- exact Git SHAs;
- blocker;
- PR metadata.

Use SQLite/Postgres only when concurrent/history requirements make a single JSON document inadequate.

### Git/worktree adapter

Every implementation issue runs in an isolated worktree and issue branch. The configured base branch may be `main`, `dev`, `staging` or another owner-approved target; workflow semantics must not assume a branch name.

The base repository must remain clean before a run creates a new worktree.

Important invariants:

- implementation/remediation writes only inside the issue worktree;
- checkpoint commits establish stable evidence boundaries;
- review evaluates a committed implementation;
- implementation evidence is tied to exact SHAs;
- unexpected code changes after the reviewed implementation block publication.

Finalization is resumable at exact repository boundaries. Final verification is
persisted before record mutation; backlog/changelog content is generated from
the reviewed parent snapshot and public-history validated before either file is
written. Record replacement uses durable temporary files and optimistic
content checks, so an owner edit is a conflict rather than an overwrite. A
finalization commit must have the reviewed implementation SHA as its direct
parent, may change only the configured backlog and changelog paths, and must
contain the exact generated record contents. The final SHA is persisted before
a non-force push. Resume reconciles one matching unrecorded finalization commit
and always looks up an existing open PR before creating one; ambiguous
repository or publication state remains in `FINALIZING` or becomes `BLOCKED`.

### Workflow runner

`src/runner.ts` is the workflow coordinator. Its durable responsibility is to move a run through valid states, invoke the appropriate phase/capability, evaluate results and decide whether to continue, block, remediate or publish.

The runner should remain readable as an executable description of the workflow rather than becoming the implementation location for every complex operation. After dogfooding proves natural seams, operations with their own invariants, evidence, recovery behavior or multiple implementations should move behind focused modules/services. Likely candidates include browser verification, review/remediation, publication and owner-decision/recovery handling.

Do **not** perform a speculative large refactor before real usage shows which boundaries are valuable.

### Coding harness

The durable interface is conceptually:

```ts
interface CodingHarness {
  plan(...): Promise<PlanResult>;
  implement(...): Promise<ExecutionResult>;
  review(...): Promise<ReviewResult>;
  remediate(...): Promise<ExecutionResult>;
  verify(...): Promise<SpecialVerificationResult>;
}
```

v0.0.1 real adapter: `CodexCliHarness`.

Harness rules:

- planning/review are read-only;
- implementation/remediation receive worktree-write access;
- special verification may create temporary/ignored artifacts but cannot alter proposed implementation scope;
- structured output is runtime-validated;
- the harness cannot mark a run merge-ready itself.

Future harnesses implement the same semantic contract rather than creating separate workflow engines.

---

## 5. Issue refinement architecture

Refinement is a separate read-only workflow from implementation.

```text
GitHub issue
   ↓
inspect target repo/docs/code/tests
   ↓
assess readiness/risk/dependencies
   ↓
propose complete rewritten issue
   ↓
remaining material questions?
   ├─ yes → owner answers
   └─ no
   ↓
preview issue diff
   ↓
explicit owner approval
   ↓
update GitHub issue
```

The refiner may recommend issue splitting or a prerequisite. It must never create/reprioritize work without explicit owner approval.

Refinement must not modify target-repository files.

---

## 6. Execution state machine

The exact state names can evolve, but v0.0.1 needs durable states covering:

```text
SELECTING
PREFLIGHT
PLANNING
WAITING_FOR_OWNER
IMPLEMENTING
VERIFYING
SPECIAL_VERIFYING
REVIEWING
SECURITY_REVIEWING
FIXING
FINAL_VERIFY
FINALIZING
READY_TO_MERGE
BLOCKED
FAILED
CANCELLED
```

State transitions belong to the orchestrator, not prompts/models.

`BLOCKED` is a normal safe outcome when progress requires owner/external action or retry limits are exhausted.

`FAILED` is reserved for unrecoverable orchestration/software failures.

---

## 7. Preflight

Preflight happens before expensive/write-capable work.

Typical checks:

- issue exists/open;
- hard dependencies are satisfied;
- target base checkout is clean;
- no clearly conflicting/open PR already handles the issue;
- configured tools are present;
- required environment variables exist;
- prohibited production boundaries are not required.

Preflight is deterministic where possible.
It fetches the base branch and reads the configured backlog at `origin/<baseBranch>` (the worktree base,
not the potentially ahead local checkout) and blocks an issue without its
`- [ ] #N — ...` row (a completed `- [x] #N — ...` row is also accepted).
It checks the issue title against the owner-approved public-history attribution
rule. Preflight blockers are persisted locally without posting GitHub comments.
The backlog row is checked again after worktree creation fetches the base branch,
before creating the worktree; both checks remain authoritative at finalization.

---

## 8. Owner decisions

Material decisions are explicit workflow records, not conversational side effects.

Categories may include:

- product;
- architecture;
- security;
- data;
- billing;
- infrastructure;
- scope;
- environment;
- irreversible action.

The planner/implementer should inspect durable repository decisions first and avoid re-asking settled questions.

Ordinary reversible implementation choices do not involve the owner.

For v0.0.1 owner decisions are requested/answered through GitHub. Only the configured decider response matching the current decision request is authoritative.

The decider is the `decisionOwner` login in `workflow.yml` when set, otherwise the repository owner segment (today's behavior for user-owned repositories). Organisation-owned targets must set `decisionOwner` to an authoritative human login: the organisation name can never match a human `/decision` reply, so preflight blocks without it instead of allowing a run that would deadlock at its first owner gate. An unresolvable decider, an unknown repository owner type, or a failed owner-type lookup also blocks before any write-capable work.

The acknowledged request comment ID and server creation time are persisted as
`pendingDecisionComment`. Decision reads use that stable time (with a one-second
query overlap), never operational `updatedAt` or a response-completion cursor.
GitHub's `since` filters **updated** comments; selection independently excludes
comments preceding the stored ID/time and still honors newer owner-authored
request headings. Replies must be strictly later than the request timestamp.
A reply stamped in the same second as the request is never accepted for that
request: re-polling the unchanged window still returns null, and editing the
reply does not help because selection uses creation time. The owner must post
a new reply with a strictly later creation timestamp.
An empty poll waits before retrying the same bounded request window, avoiding
missed replies during an in-flight response or restart. Lookup failures leave
the gate waiting; a pending decision cannot enter write-capable execution.

One bounded comment fetch supplies both acceptance and near-miss diagnostics.
Only `/decision`-like bodies count (the case-insensitive command followed by
space, colon, newline, carriage return, tab or end-of-body); ordinary comments
stay silent. When no answer is accepted, the latest rejected candidate is
reported once per polling observation locally, with reason, bounded author,
comment ID and creation timestamp, never the answer/body. Rejection reasons
are timestamp not strictly later, wrong account, then unrecognized prefix, in
that precedence. Acceptance still requires the trimmed, case-insensitive
`/decision ` prefix and a nonempty answer. Editing syntax can help; editing
cannot repair a creation-time rejection. No diagnostic is posted to GitHub.
`lastDecisionNearMiss` persists only reason, author, comment ID and observation
time, allowing offline `status` to distinguish nothing seen from a rejected
reply. Repeated identical observations do not rewrite that metadata; a new
gate or accepted answer clears it. Request identity and polling bounds do not
change.

Legacy pending decisions without an acknowledged comment identity, and requests
whose POST response/state persistence was lost, stop for inspection rather than
guessing an anchor or posting a duplicate request. The owner must inspect the
GitHub request and any worktree, preserve/archive the old run using manual
recovery, and start a fresh run before further execution.

---

## 9. Verification architecture

### Baseline deterministic verification

Configured shell commands execute directly. Exit status/output is evidence.

The command definitions are owner-authored, but verification runs after the
harness has written the worktree: scripts, tests and dependencies it executes
may now be model-authored. Preflight and verification commands therefore are
not a credential-trust boundary. Their child environment uses the same
explicit credential denylist as the harness (in `src/git-env.ts`). GitHub API
authentication remains in-process; orchestrator-owned Git keeps operator
transport configuration for push.

A normal target repository may use:

```text
lint
→ typecheck
→ unit/integration tests
→ build
```

The exact commands are repository configuration.

Preflight and deterministic verification share conservative per-command limits
(120 seconds and 256 KiB captured output by default). Timeout, non-zero exit,
and combined stdout/stderr overflow are failures, including overflow with exit
code zero. Captured output includes a stable truncation marker within the byte
cap (minimum 46 bytes), without splitting UTF-8 characters. Commands may be
strings using the existing argument parser or argv arrays; neither implicitly
invokes a shell. Shell syntax requires an explicit trusted `sh -c` invocation.
Verification persists failure reason, exit code and truncation status separately
from captured output, so silent timeouts remain diagnosable.

### Special verification

Policy may require additional evidence:

- browser/e2e;
- migration;
- external-service/sandbox verification.

For frontend/browser work, the preferred future deterministic browser layer is **Playwright**. Playwright-backed verification should execute real user flows and may capture assertions, screenshots, traces, console/network failures and relevant artifacts. Evidence must be associated with the exact implementation SHA, and any implementation change invalidates stale browser evidence.

AI-guided browser inspection may later supplement deterministic Playwright tests for UX/design judgment, but it does not replace deterministic E2E assertions.

Special verification may use the harness to operate tools but cannot mutate tracked implementation state.

### Final verification

After remediation/review, deterministic verification runs again before publication.

---

## 10. Review and remediation

Fresh review receives repository context, issue requirements, actual diff/code and verification evidence. It should not receive a persuasive implementer narrative that biases the reviewer.

Findings:

- `BLOCKER` — cannot complete safely/correctly;
- `DEFECT` — demonstrable in-scope implementation error;
- `FOLLOW_UP` — useful adjacent/future work outside current issue.

Only `BLOCKER` and `DEFECT` authorize automatic remediation.

`FOLLOW_UP` may be surfaced to the owner but does not expand current scope or automatically create backlog work.

After remediation:

```text
code changed
→ new checkpoint SHA
→ deterministic verification
→ required special verification
→ required reviews again
```

Retries are bounded by stage-specific budgets.

---

## 11. Evidence boundary

A central invariant:

> **The implementation presented for merge is the implementation that passed required verification/review.**

Store exact SHAs for implementation, verification and review.

If implementation changes, stale review/special-verification evidence cannot be reused.

Before finalization, `HEAD` must match the reviewed implementation SHA.

Finalization may then change only explicitly allowed project-record files such as backlog/changelog.

### Public-history attribution policy

Owner decision (issue #23): the public-history guard rejects genuine
self-attribution constructions only. Public-history text (changelog entry, PR
body) must describe delivered work, verification evidence and review outcomes
in product/implementation terms, not attribute authorship or execution to an
internal harness, model, agent or automation mechanism. Mentions of harnesses,
models or agents as the subject matter of the work itself are legitimate and
publishable.

The issue title is in scope for the guard as part of the changelog entry; the
guard is construction-scoped, so legitimate titles pass instead of being
exempted.

- Publishable subject matter: `Bound the Codex invocation`,
  `The coding agent now stops at the timeout.`,
  `types generated by the build`.
- Still rejected: `Generated by <harness>`, `Codex fixed the bug`
  (actor-first), `Uses Codex …`, `Used <agent/automation>`,
  `co-authored-by <model>`,
  a bare harness byline (a line containing only the harness name).

Non-`gpt` model families remain a known limitation, deferred to v0.0.4
multi-harness work (decision recorded in #35; `gpt`-only stays).

### Payload bounds and fail-closed oversized inputs

Issue contracts are section-aware bounded (workflow requirements, acceptance
criteria, verification requirements, dependencies, risk and goal preserved
first) with explicit original/retained/omitted-section metadata. Diffs keep
the changed-file list visible when the body is cut. Every truncation carries
a deterministic `...[payload truncated by dev-orchestrator...]...` marker
without splitting UTF-8 characters. Metadata and body share one byte budget:
headings and file paths are capped with omission counts, so every bounded
output holds its exact ceiling including tiny budgets. The external GitHub
blocker comment is capped independently (8 KiB) below the durable copy.

Oversized issue contracts and diffs block with an actionable narrow-or-split
handoff before any harness call or passing gate; the review full-diff read is
capture-bounded at the Git boundary (`diffBytes`), and capture overflow maps
to the same narrow-or-split blocker with the capped file list and no verdict,
without materializing the full diff or retaining its bytes in the error.
Changed-file listings are capture-bounded too (1 MiB anti-amplification
ceiling, separate from the review budget): `changedFilesBetween` overflows to
a concise content-free BLOCKED handoff at every call site (policy
strengthening, special verification, review, and both finalization
file-boundary proofs), and finalization never proceeds without its
file-boundary proof. Oversized assembled prompts
block for the same reason. Oversized harness decisions/findings are rejected
before they can become accepted evidence. Malformed harness JSON becomes a
parse rejection through the same handler; missing/unreadable output files are
classified at the read boundary only and produce a plain BLOCKED handoff (an
owner-accepted exception to ambiguous-write handling, not a SHA-gated
recovery). Rejected write-capable output (implementation/remediation)
persists a durable SHA boundary (`rejectedWrite { stage, headBefore,
headAfter }`) when the tree changed, so resume requires both a clean tree
and HEAD equal to the pre-call SHA before another worker is invoked; a clean
tree alone never accepts a worker-created commit. An unknown pre-call SHA
(`headBefore: null`) requires manual recovery. The SHA gate is enforced from
the durable record, never from diagnostic wording, and is cleared atomically
with the transition out of BLOCKED; publication states reject unresolved
`rejectedWrite`. Legacy blockers without the record keep dirty-only recovery
as an owner-accepted compatibility exception. Rejected remediation attempts
retain double-charge accounting (scheduling plus rejection increments);
`completePendingRemediation` enforces admission with a fresh-vs-resumed
distinction so the first freshly scheduled attempt may run at the budget
while resumed retries use `>=` exhaustion without invoking workers. A durable
one-shot owner-continuation token (`pendingRemediationOwnerContinuation`)
preserves that admission when a `NEEDS_OWNER` answer arrives on a later
resume; it is set on the state entering `WAITING_FOR_OWNER` so both the gate
checkpoint and the acknowledged comment-identity save carry it (a crash after
either save still leaves the admission durable), consumed before the next
harness call, never set at scheduling
time, and cleared with pending findings, so interrupted reservations still
block once exhausted and later rejected retries still enforce `>=`. A gate
request with no acknowledged comment identity still cannot resume
automatically.
Status output keeps only recent failures plus explicit omission counts within
its byte ceiling. Changelog bodies use the configured public-history budget
with an assembled-record cap. PR bodies apply an independent conservative
project ceiling of 60,000 UTF-8 bytes (`min(publicHistoryBytes*4, 60000)`,
not GitHub's documented maximum) with essentials reserved first (issue
reference, gate outcomes, validation totals, omission notices) and bounded
check names, follow-up titles and delivery summary fitted into the remainder,
without duplicating command output, finding evidence or owner answers.

---

## 12. Finalization and publication

Finalization must be crash-safe and idempotent.

Required ordering conceptually:

```text
validate final public-history content
→ mutate allowed project records
→ create finalization commit
→ persist/reconcile final SHA
→ push branch (safe retry)
→ create/reuse PR (safe retry)
→ READY_TO_MERGE
```

A restart must be able to recognize already-completed safe steps rather than duplicate them.

v0.0.1 never merges or deploys automatically.

Later unattended operation should also define post-merge cleanup: once GitHub confirms the owner-approved PR is merged, the issue worktree and implementation branch may be removed under a bounded, idempotent cleanup contract. Cleanup must never infer a merge from local state alone.

---

## 13. Recovery

On startup/resume, show recovered state before new write-capable execution.

Safe durable evidence may be reused only when it still applies to the exact repository/SHA.

If a write-capable process ended with ambiguous uncommitted changes and no trustworthy structured completion evidence, block rather than guess.

A blocked handoff should explain:

- goal;
- current state;
- what succeeded;
- what failed;
- relevant attempts/checks;
- recommended owner action when known;
- how to resume.

---

## 14. Security boundaries

- Never commit/log secrets.
- Keep credentials out of model prompts whenever possible.
- Harness and configured-command children share a credential-filtered environment:
  `src/git-env.ts` explicitly denies GitHub (`GITHUB_TOKEN`, `GH_TOKEN`,
  `GITHUB_ENTERPRISE_TOKEN`, `GH_ENTERPRISE_TOKEN`), package registry
  (`NPM_TOKEN`, `NODE_AUTH_TOKEN`), AWS (`AWS_ACCESS_KEY_ID`,
  `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_SECURITY_TOKEN`),
  `AZURE_CLIENT_SECRET`, and `GOOGLE_API_KEY`. This denylist protects against
  inherited environment credentials; it does not sandbox file access,
  credential helpers or network access. Other credentials require separate
  handling before running untrusted worktree code.
- Do not expose production credentials by default.
- Never autonomously mutate production/deploy/merge in v0.0.1.
- Planning/review remain read-only.
- GitHub owner decisions are authenticated by the configured decider login (`decisionOwner`, defaulting to the repository owner segment).
- Destructive Git operations are not part of normal workflow.
- Repository/record path boundaries are enforced before preflight: the
  configured repository must be an existing Git worktree top level (not a
  symlink; trailing separators are stripped before leaf inspection),
  backlog/changelog paths must resolve beneath that root, absolute escapes
  and raw `..` segments are rejected before normalization, symlinked record
  targets are rejected, and canonical containment is re-checked after symlink
  resolution. A `.git` file must identify an admin directory directly beneath
  its canonical common directory's `worktrees/`, with a regular HEAD and a
  `gitdir` back-pointer to that file. Reference reads are no-follow and capped
  at 4096 bytes. Record files must be readable. Git itself confirms effective
   identity (top level, git/common dirs, worktree registration) in a locked
   environment; every orchestrator Git invocation carries the validated
   binding explicitly (`--git-dir` plus `--work-tree` alongside a scrubbed
   repository-selection environment), so a swapped `.git` pointer or retained
   configuration cannot redirect it. The binding is re-proved, never reused
   blindly: before harness use, before each checkpoint commit, before
   finalization, again after write-capable final verification, and again
   before push. Issue worktree creation proves its destination first (the
   leaf must be absent and the ancestor chain symlink-free): pre-creation
   failures reject locally with zero GitHub calls, and a worktree this run
   created but failed to validate is rolled back (registration, branch and
   directory removed). Standard `locked` and `prunable` worktree-list fields
   are accepted; unknown fields still fail closed.
   Harness and configured preflight/verification commands additionally use
   the shared credential denylist above; their descendant Git invocations do not
   automatically inherit the orchestrator's binding, and retained
   non-scrubbed configuration (such as system/global Git config) can still
   affect them. Repository-selection scrubbing and credential filtering are
   not a filesystem sandbox. Resume compares
  the re-resolved configuration against the paths persisted at creation and
  rejects locally with the checkpoint byte-identical on mismatch; runs without
  persisted resolved paths always reject and require a fresh run. Finalization
  binds the validated worktree (canonical root plus device/inode) before
  write-capable verification and re-proves it at every record read, commit and
  publication step. The normalized repository, worktree and record paths are
  printed before any write-capable execution.
- Dev Orchestrator self-modification or authority expansion always requires explicit owner approval.

---

## 15. Future seams, not current architecture

Preserve clean seams for later:

- product/design-intent refinement into proposed bounded implementation slices, with explicit owner approval before issue/backlog mutation;
- capability-class model routing/fallbacks;
- OpenCode/Claude Code harnesses;
- OpenRouter/direct model APIs;
- context compaction/handoffs;
- hard cost budgets;
- Playwright-backed browser verification and artifact/evidence handling;
- daemon/always-on service and sequential eligible-backlog execution;
- GitHub-first remote status/owner decisions suitable for phone-based supervision;
- post-merge branch/worktree cleanup;
- notifications/messaging;
- safe parallel issue execution;
- multi-repository workers;
- low-risk auto-merge;
- hosted/team persistence.

Do not build these abstractions until real v0.0.1 usage demonstrates the need.
