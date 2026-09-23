# Issue #12 — iteration 5 review

Date: 2026-09-23

## Verdict

**Changes required.** Two fresh reviews over the full diff each failed part of
the candidate: the independent correctness review found two BLOCKERs and one
DEFECT; the separate adversarial security review found two DEFECTs and one
FOLLOW_UP. The coordinator confirmed the shared mechanisms and consolidates
them into four findings below (1 BLOCKER, 2 DEFECTs, 1 FOLLOW_UP).

- Issue: https://github.com/jurreCNSDR/dev-orchestrator/issues/12
- Candidate: `5b53226400b783888d648abc354aafbb55d736fe`
- Base: `82e71b39727b2ca67cf0f477aa72def009708182`
- Scope: complete issue implementation (all four commits: `8f764fc`,
  `75fb5e1`, `3c34a38`, `5b53226` — the last pins Git worktrees with
  `--work-tree` and scrubs harness/bounded-command environments).
- Branch at review: `issue/12-path-boundaries`.
- `git status --short` at review: only untracked prior review evidence
  (`docs/ISSUE-12-ITERATION-3-REVIEW.md`,
  `docs/ISSUE-12-ITERATION-4-REVIEW.md`); this report is likewise untracked
  and is not part of the candidate.
- Both reviewers worked in separate fresh subagent contexts without earlier
  review conclusions and formed findings before reading prior reports; the
  coordinator then confirmed the key mechanics with independent probes.
- This report records evidence about the candidate; it does not change product
  policy or authorize remediation, publication, or merge.

## Validation (on the committed candidate SHA)

| Check | Result |
| --- | --- |
| `pnpm lint` (via `npm exec --yes --package=pnpm@10.15.1 -- pnpm lint`; `pnpm` not on PATH) | Passed |
| `pnpm typecheck` | Passed |
| `pnpm build` | Passed |
| `pnpm test` (full suite, first run, no code change since commit) | Passed: 15 files, 143 tests |
| `git diff --check 82e71b3..5b53226` | Passed |
| Independent reviewer focused run (`paths`, `git-env`, `finalize`, `refinement`, `workflow.integration`) | Passed: 5 files, 73 tests |
| Adversary focused runs (`git-env`, `paths`) | Passed: 4/4 and 42/42 |
| Coordinator probes (disposable `/tmp` fixtures, real `git`, no live GitHub/model use) | Confirmed F12-01 mechanism, `--git-dir` control, and F12-03 locked token (see below) |

No implementation edits or commits were made during review. The pre-commit
baseline (143/143 on identical tracked content) was re-run after commit and
bound to `5b53226` as recorded above; this run showed none of the
`lock-hardening` timing flakiness noted in iteration 4.

## Independent correctness review (fresh context)

Verdict: **CHANGES REQUIRED** — 2 BLOCKERs (High), 1 DEFECT (Medium).
Reported IDs `CR12-01..CR12-03` (local to that review):

- **CR12-01 — Final verification can redirect finalization commits and
  publication into another repository (BLOCKER, High, reproduced).**
  `src/runner.ts:704-714` validates worktree identity *before* write-capable
  final verification; subsequent guards (`:725-780`, `:847-854`) check only
  directory/record boundaries, then commit/push without revalidating Git
  identity. The binding (`src/paths.ts:337-390`) checks canonical
  root/device/inode and record containment, not `.git` identity; the
  `--work-tree` pin (`src/git.ts:16-17`, `src/git-env.ts:79-80`) still
  discovers the Git directory from mutable metadata. Reproduction via the
  verification seam (deterministic stage-time `.git`-pointer swap to a clone
  holding the reviewed SHA/branch, then passing verification) produced a
  wrong-repository commit pushed to the clone's bare origin and
  `READY_TO_MERGE`.
- **CR12-02 — Symlinked worktree parent receives checkout writes before
  rejection (BLOCKER, High, reproduced).** `src/runner.ts:340-358` creates the
  worktree (via `src/git.ts:37-42` fetch, recursive parent creation,
  `git worktree add`) before `requireWorktree()`; `src/git-identity.ts:220-221`
  rejects afterward. With a symlinked `.dev-orchestrator-worktrees` parent,
  Git checked out files into the outside destination and created the issue
  branch/registration before rejection; a fake GitHub blocker comment was also
  posted. The harness was not invoked.
- **CR12-03 — Locked/prunable worktree entries reject valid repositories
  (DEFECT, Medium, reproduced).** `src/git-identity.ts:83-101` accepts only
  `worktree`/`HEAD`/`branch`/`bare`/`detached` tokens, so standard `locked`
  (with reason) and `prunable` entries fail closed before the stale-entry
  logic at `:124-129`. An unrelated locked or stale sibling worktree blocks an
  otherwise valid run.

## Adversarial security review (separate fresh context)

Verdict: **CHANGES REQUIRED** — 2 DEFECTs, 1 FOLLOW_UP, no BLOCKER.
Reported IDs `R12-11..R12-13`:

- **R12-11 — `--work-tree` pin does not bind git-dir; swapped `.git`
  redirects orchestrator commits (DEFECT, High).** Same mechanism as CR12-01,
  proven as a commit primitive: pinned `rev-parse`/`add`/`commit` follow the
  swapped pointer into the victim (commit count 1→2, victim HEAD advanced).
  Classified DEFECT rather than BLOCKER because every harness/config-driven
  swap the adversary constructed was caught by re-validation gates; reaching
  the window needs a trusted verification-stage write or an external
  check→use race. Record-boundary guards pass while `.git` points at the
  victim, so only identity re-validation closes the channel.
- **R12-12 — `createIssueWorktree` under a symlinked parent plants the
  worktree inside the victim tree (DEFECT, Medium).** Same mechanism as
  CR12-02: no parent-chain validation in `src/git.ts:31-44`; downstream
  `assertIssueWorktree` rejects it (BLOCKED, no wrong-tree harness execution,
  victim tracked files byte-identical). Residual damage: stray untracked
  directory plus worktree registration/branch, no automatic rollback.
- **R12-13 — Finalization record-IO errors surface as exceptions instead of
  BLOCKED handoffs (FOLLOW_UP, Low).** `src/finalize.ts:96-97,104-110` throw
  plain `Error`; `src/runner.ts:688-696` converts only
  `InvalidRepositoryPathError` to BLOCKED. Pre-existing from #6, not a
  boundary bypass.

## Coordinator confirmation

The coordinator independently reproduced the load-bearing mechanics on
disposable fixtures (real `git` 2.49.0, no live GitHub/model use):

1. **Pin bypass:** with a linked worktree's `.git` file overwritten to
   `gitdir: <victim>/.git`, `git --work-tree=<wt> rev-parse HEAD` (run with
   `cwd=<wt>`, as the production adapter does) returned the **victim HEAD**
   (`81a2c04`) instead of the worktree's true HEAD (`af8bd8e`).
2. **Fix direction:** adding `--git-dir=<validated admin dir>` to the same
   invocation returned the true worktree HEAD (`af8bd8e`), ignoring the
   swapped pointer.
3. **Parser gap:** `git worktree list --porcelain` for a sibling locked with
   `git worktree lock --reason "offline disk"` emits a `locked offline disk`
   token, which `parseWorktreeListPorcelainZ` rejects
   (`Unrecognized git worktree list entry`), failing a run whose selected
   worktree is otherwise valid.

Code reading confirms the window: `finalizeChecked` (`src/runner.ts:698-866`)
re-proves identity at `:704`, runs final verification at `:714`, then
performs `headSha`/`workingTreeFiles`/`commitAll` (`:731-780`) and
`pushBranch` (`:854`) guarded only by record-binding checks — no Git-identity
re-proof. Likewise `ensureWorktree` (`:340-358`) mutates (fetch, `mkdir`,
`worktree add`) before `requireWorktree` (`:358`).

## Consolidated findings (coordinator)

`F12-01` merges CR12-01 + R12-11 (same mechanism); `F12-02` merges CR12-02 +
R12-12 (same mechanism). Severities below are the coordinator's, with
rationale.

### F12-01 — `.git`-pointer swap after the last identity proof redirects orchestrator commits/push (BLOCKER, High)

The `--work-tree` pin selects the worktree directory but leaves Git-directory
discovery to the mutable `.git` pointer. After `finalizeChecked`'s single
identity proof (before final verification), every subsequent Git operation —
SHA checks, `commitAll`, `pushBranch` — follows whatever `.git` currently
says. The independent reviewer demonstrated the full impact: wrong-repository
finalization commit, push to the wrong origin, `READY_TO_MERGE`. Record
binding does not cover this channel (adversary probe: bounds pass while
`.git` points at the victim).

BLOCKER rather than DEFECT because a deterministic in-stage swap (not a
concurrent race) produced wrong-repository publication of a merge candidate —
a direct violation of the evidence-boundary invariant and of the issue's
"no Git mutation on rejected paths" requirement. Reachability qualifier
(accepted from the adversary): harness- or config-driven swaps attempted
through supported paths are blocked at re-validation gates; the open window
is post-last-re-proof and needs a verification-stage write or an external
in-window actor. That narrows but does not remove the BLOCKER: verification
commands run with the worktree as `cwd` (see SEC-02), and the fix is cheap.

Required correction: pin `--git-dir=<validated gitDir>` alongside
`--work-tree` for all orchestrator Git invocations (identity is known at
every use site); re-prove Git identity after final verification and before
commit/push (not just record bounds); add a regression that swaps `.git`
post-validation and asserts the decoy is untouched and the run BLOCKs.

### F12-02 — Worktree creation under a symlinked parent writes outside before rejection (DEFECT, High)

`mkdir` + `git worktree add` run before any destination validation, so a
symlinked `.dev-orchestrator-worktrees` parent yields an outside checkout,
plus a new branch/registration and (on the rejection path) a GitHub blocker
comment — Git and GitHub mutations caused by a path the system then rejects,
against the issue's explicit verification requirement.

DEFECT rather than BLOCKER (coordinator downgrade of CR12-02 with rationale):
the run ends BLOCKED, the harness never executes in the wrong tree, and
victim tracked files were byte-identical in both reproductions — materially
below the iteration-3 R12-02 precedent (wrong-repo harness execution). High
rather than Medium because files are still planted outside the intended
destination with no rollback.

Required correction: validate the expected destination's ancestor chain
(`lstat` symlink-free, canonical, inside the expected parent) before
`mkdir`/fetch/`worktree add`; on post-creation validation failure, remove the
registration (`git worktree remove --force`) and the stray directory;
regression asserting no outside files, no new branch/registration, and zero
GitHub calls.

### F12-03 — Standard locked/prunable worktree entries reject valid repositories (DEFECT, Medium)

As reported in CR12-03 and confirmed by the coordinator probe above.

Required correction: parse standard `locked` (with optional reason) and
`prunable` fields while keeping fail-closed treatment of genuinely unknown
tokens; validate the selected worktree independently of harmless sibling
metadata; regression with a locked sibling and a stale prunable registration.

### F12-04 — Finalization record-IO errors bypass the BLOCKED handoff (FOLLOW_UP, Low)

As reported in R12-13. Convert record-content mismatches at
`src/finalize.ts:96-110` into the standard blocked handoff (or record an
explicit owner decision to keep the throw), since these surface during
publication-adjacent handling.

## Reconciliation: R12-01..R12-10 against candidate `5b53226`

All ten prior findings are **closed for their reported cases** (high
confidence: both reviewers' isolated runtime evidence plus the 143-test
suite). F12-01/F12-02 are residual windows adjacent to — not reopenings
of — the original cases.

| ID | Prior failure | Iteration-5 evidence | Status |
| --- | --- | --- | --- |
| R12-01 | Git metadata redirects into another repo | Forged `.git`/commondir/back-pointer/oversized/symlinked entries rejected (`src/paths.ts:168-233`); `core.worktree` plant fails closed via Git-authoritative identity (`src/git-identity.ts:141-160`); hostile-env suite `tests/paths.test.ts:940-1011` passes | Closed (residual post-proof window → F12-01) |
| R12-02 | Existing/persisted worktrees lack identity validation | Exact path + `lstat` + `realpath===path` + topLevel/commonDir/branch/registration (`src/git-identity.ts:200-242`), enforced pre-harness/pre-commit/pre-finalize (`src/runner.ts:356-361,449,504,704`); leaf-symlink and metadata-retarget suites pass | Closed (creation-ordering window → F12-02) |
| R12-03 | Path-mismatch recovery bypasses owner gate | `checkResumePaths` throws before adapters/save (`src/runner.ts:176-192`); suite `tests/paths.test.ts:645-710` preserves checkpoint/pending decision | Closed |
| R12-04 | Finalization accepts ancestor substitution | `WorktreeBinding{root,dev,ino}` never re-derived (`src/finalize.ts:18-35`), re-proved at every record guard (`src/paths.ts:334-387`); ancestor-swap probes rejected with records byte-identical | Closed (binding covers filesystem identity, not `.git` identity → F12-01) |
| R12-05 | Direct refinement bypasses validation | Service owns admission (`src/refinement.ts:32-35`); direct-call suite `tests/refinement.test.ts:242-268` shows zero adapter calls on rejection | Closed |
| R12-06 | Rejected resume causes GitHub mutation | Mismatch/legacy rejections throw before any adapter use; suites assert empty fetch/comment/harness lists plus byte-identical bytes | Closed (creation-rejection comment path → F12-02) |
| R12-07 | Contained traversal normalized not rejected | Raw `..` rejected pre-normalization (`src/paths.ts:239-241`); both reviewers' probes reject contained and outward traversal | Closed |
| R12-08 | Trailing-separator leaf-symlink bypass | Separators stripped before leaf `lstat` (`src/paths.ts:94-105`); `alias`, `alias/`, `alias///` all rejected | Closed |
| R12-09 | Ineffective `-c core.worktree` execution pin | Pin is now `--work-tree` (`src/git-env.ts:79-80`, `src/git.ts:16-17`); conflicting-`core.worktree` suites (`tests/paths.test.ts:1013-1062`) pass | Closed for worktree selection (does not pin git-dir → F12-01) |
| R12-10 | Harness/bounded commands inherit unscrubbed `GIT_*` | `executionGitEnv()` applied to harness spawns (`src/harness.ts:170`) and bounded commands (`src/command-runner.ts:21`); exact-repro plus suite `tests/git-env.test.ts` 4/4 pass | Closed |

The iteration-4 correctness PASS is **not** carried forward: its scope did not
cover the F12-01 post-proof window, the F12-02 creation-ordering window, or
the F12-03 parser gap.

## Acceptance and attack coverage (iteration 5)

| Area | Assessment |
| --- | --- |
| Valid relative/contained-absolute records | Accepted, canonicalized |
| Outward/nested/bare-`..` traversal, sibling-prefix, encoded `..` | Rejected pre-normalization |
| Symlink repo leaf incl. `alias/`, `alias///`; symlink record/ancestor/trailing-slash records; missing/dir/FIFO/unreadable | Rejected |
| Forged `.git`/commondir/back-pointer/oversized/symlinked entries; `.git`→dir | Rejected at admission/validation |
| Local `core.worktree` plant at validation; hostile `GIT_*` at validation/execution; R12-09/R12-10 exact repros | Blocked/fixed; suites pass |
| Foreign/unregistered/symlink/subdir/bare/detached worktrees; branch mismatch | Blocked |
| In-window `.git`/metadata swap *before* a re-validation point | Blocked, decoy unchanged |
| `.git` swap *after* the last re-proof (final verification → commit → push) | **Redirects: F12-01** |
| Worktree creation under symlinked parent | **Outside checkout + registration before rejection: F12-02** |
| Locked/stale sibling worktree registrations | **Valid run rejected: F12-03** |
| Resume mismatch/legacy; owner-gate restore; direct `refineIssue` abuse | Local throw, zero GitHub calls, checkpoint/pending preserved |
| Finalization ancestor/record substitution | Blocked, records byte-identical |
| Record-IO error handling path | Throws instead of BLOCKED handoff: F12-04 |

## Proposed bounded remediation (still within #12)

1. **Bind the Git directory (F12-01):** pass `--git-dir=<validated gitDir>`
   with `--work-tree` on every orchestrator Git invocation; re-prove Git
   identity after final verification and before commit/push; regression with a
   post-validation `.git` swap asserting decoy refs/objects untouched and a
   BLOCKED handoff.
2. **Validate before creation (F12-02):** prove the expected destination's
   ancestor chain before `mkdir`/fetch/`worktree add`; roll back registration
   and stray directories on post-creation validation failure; regression
   asserting no outside files, no branch/registration, zero GitHub calls.
3. **Parse standard worktree fields (F12-03):** accept `locked` (optional
   reason) and `prunable` while failing closed on unknown tokens; regression
   with locked + stale siblings.
4. **Handoff consistency (F12-04):** route finalization record-content errors
   into BLOCKED rather than raw throws.
5. **Align docs:** correct `docs/ARCHITECTURE.md` §14 to describe the actual
   pin (`--work-tree` + `--git-dir`), the scrub boundary (repository
   selection only, retained config can still affect descendants), and the
   re-proof points.
6. **Evidence:** rerun all four baseline checks, establish a new candidate
   SHA, and repeat both fresh reviews (independent + adversarial) on that SHA.
   No implementation changes or owner acceptances were made during this review.

## Limitations

- macOS (darwin, git 2.49.0, node v25.3.0) only; Linux unverified.
- Fake GitHub/harness adapters; no live remote publication or real model
  execution. Actual commits/pushes were confined to disposable local
  repositories (independent review) or avoided entirely (adversary probes,
  coordinator probes).
- The F12-01 end-to-end demonstration used the injected verification seam for
  the stage-time swap; downstream finalization, Git, and state handling were
  production code. Check→use races were demonstrated via simulated swaps, not
  by winning a live race.
- `PATH`-shimmed `git`, hooks/ssh config, and operator-compromised global
  identity remain outside the threat model.
- Full `pnpm test` passed first-try on the committed SHA (no rerun needed);
  the iteration-4 `lock-hardening` flake did not recur.
