# Issue #12 — iteration 4 review

Date: 2026-09-17

## Verdict

**Changes required.** The fresh independent correctness review passed, and all
eight iteration-3 findings (R12-01..R12-08) are closed with evidence on the new
candidate. The separate adversarial security review found two new DEFECTs in
the iteration-4 Git execution contract that must be fixed or have the
documented contract corrected before merge.

- Issue: https://github.com/jurreCNSDR/dev-orchestrator/issues/12
- Candidate: `3c34a387c374ca25c006caf89a47b49e5a747109`
- Base: `82e71b39727b2ca67cf0f477aa72def009708182`
- Scope: complete issue implementation (all three commits:
  `8f764fc`, `75fb5e1`, `3c34a38`).
- Branch at review: `issue/12-path-boundaries`.
- `git status --short` at review start: only untracked
  `docs/ISSUE-12-ITERATION-3-REVIEW.md` (prior review evidence, not part of
  candidate).
- Reviewers used separate fresh subagent contexts without earlier review
  conclusions; the coordinator then reproduced the new DEFECTs and re-probed
  R12-01..R12-08.
- This report records evidence about the candidate; it does not change product
  policy or authorize remediation, publication, or merge.

## Validation

| Check | Result |
| --- | --- |
| `pnpm lint` (via `npm exec --yes --package=pnpm@10.15.1 -- pnpm lint`) | Passed |
| `pnpm typecheck` | Passed |
| `pnpm build` | Passed |
| `pnpm test` run 1 | 135 passed, 2 failed (`tests/lock-hardening.test.ts` shutdown-ownership timeouts) |
| `pnpm test` run 2 (rerun, no code change) | Passed: 14 files, 137 tests |
| `pnpm exec vitest run tests/lock-hardening.test.ts --no-cache` (isolated) | Passed: 10 tests |
| `pnpm exec vitest run tests/paths.test.ts tests/finalize.test.ts tests/refinement.test.ts tests/workflow.integration.test.ts --no-cache` | Passed: 4 files, 67 tests |
| `git diff --check 82e71b3..3c34a38` | Passed |

The first full-test failure was two `lock-hardening` timing-sensitive
shutdown tests (`keeps ownership during harness shutdown, including repeated
signals` and one sibling, 6s timeout). Both pass in isolation and the full
suite passes on rerun with no code change, consistent with resource contention
rather than a deterministic #12 regression. It is recorded here so a future
run does not silently ignore flakiness.

Probes used disposable local repositories under `/tmp`, local bare remotes,
and fake GitHub/harness adapters. No live GitHub mutations or real
model/harness execution were used. Coordinating probes confirmed the `-c
core.worktree` pin failure and `GIT_DIR`/`GIT_WORK_TREE` inheritance into
bounded commands with actual command output.

## Independent correctness review (fresh context)

Verdict: **PASS**. No BLOCKER or DEFECT.

The independent reviewer, working without prior findings, mapped every
acceptance criterion to implementation/tests/docs:

- Config resolution/validation: `src/paths.ts:77-118` (`resolveRepositoryRoot`
  with trailing-slash strip, `lstat` leaf check, `realpath`,
  `assertWorktreeMarker` + `assertGitWorktreeIdentity`), `src/git-identity.ts:141-160`,
  `src/paths.ts:395-406` in-place normalization. Entry points
  `src/runner.ts:93-99,198-204`, `src/refinement.ts:34-35`, `src/cli.ts:81,69`.
  `loadConfig` staying schema-only (`src/config.ts:63-73`) is documented and
  consistently paired with operational normalization; `status` stays read-only
  with drift warning (`src/cli.ts:125-141`).
- Record containment: `src/paths.ts:235-284`, `isOutsideRoot:286-289`,
  `assertContainedAncestors:298-317`, canonical `realpath` check, readability,
  canonical return.
- Ordering: CLI fail-fast before lock/preflight (`src/cli.ts:76-81`);
  runner normalize→print→`assertNoActiveRun`→`getIssue`→preflight;
  refinement normalize→print before adapters; resume re-resolve→load→
  `checkResumePaths` before `getIssue` (`src/runner.ts:176-204`).
- Recovery preserves exact stage/pending/blocker byte-identically (tests
  `tests/paths.test.ts:549-578,610-643,645-710,712-754,756-836`).
- Finalization binding derived from `ValidatedWorktree`, never re-derived
  (`src/finalize.ts:18-35,43,89,93,105`), re-proved at every read/commit/
  publication step (`src/runner.ts:698-866`).
- Three FOLLOW_UPs only (fd-vs-path TOCTOU window, theoretical inode reuse
  gated by additional checks, `runNext` print ordering). No action required
  for #12.

## Adversarial security review (separate fresh context)

Verdict: **CHANGES REQUIRED** (2 DEFECTs, ~70 probes, all boundary bypasses
blocked except the two contract defects below).

The adversary confirmed no deterministic end-to-end wrong-repository write:
forged `.git`/commondir/marker, symlink repo/record/ancestor, traversal,
absolute escapes, sibling-prefix, FIFO/dir/dangling, oversized pointer,
hostile `GIT_DIR`/`GIT_WORK_TREE`/`GIT_CONFIG_*` during validation, branch
mismatch, foreign unregistered worktree, rename-replace worktree, record
swap-to-symlink/dir/delete, resume mismatch, and direct `refineIssue` abuse
were all blocked with victim fixtures byte-identical.

### R12-09 — `-c core.worktree` execution pin is ineffective (DEFECT, Medium)

Evidence: `src/git-env.ts:62-68`; use `src/git.ts:15-17`; contract
`docs/ARCHITECTURE.md:544-546`.

Coordinating reproduction (disposable `/tmp/adv12-verify/repo` with local
`core.worktree=/tmp/adv12-verify/victim` dirty):

```text
git -C "$REPO" -c core.worktree="$REPO" status --porcelain
→ shows victim deletions + victim untracked files (victim status, not repo)

git -C "$REPO" -c core.worktree="$REPO" rev-parse --show-toplevel
→ /private/tmp/adv12-verify/victim
```

`-c core.worktree` does not outrank local `core.worktree` for worktree
selection/toplevel reporting on git 2.49.0. The code comment and architecture
claim (“`-c` outranks system/global/local”, “validated identity and execution
cannot disagree” via pinning) are false.

Why DEFECT, not BLOCKER: discovery-based re-validation fails closed under the
same plant (`assertGitWorktreeIdentity` reports `topLevel=victim`,
`insideWorkTree=false`, validation rejects; `requireWorktree` precedes both
`commitAll` sites `src/runner.ts:449,504` and finalization binding
`src/runner.ts:704`). No wrong-repo commit/push was achievable. Residual
exposure is `createIssueWorktree` fetch/add (no same-process discovery
pre-check) plantable only in-window by an actor who can already write
repo config, plus evidence confusion that terminates in BLOCKED.

Required correction: pin with `--work-tree=<cwd>` (or explicit
`GIT_DIR`+`GIT_WORK_TREE` from validated identity) for orchestrator Git
execution, add a regression test with local `core.worktree` pointing at a
dirty victim asserting repo-observed status, and correct the contract comment
in `src/git-env.ts` and `docs/ARCHITECTURE.md`.

### R12-10 — Harness and bounded commands inherit unscrubbed `GIT_*` (DEFECT, Medium)

Evidence: `src/harness.ts:165` (`execa("codex", args, { cwd, stdio: "inherit" })`,
no `env`); `src/command-runner.ts:12-17` (`runProcess(file, args, { cwd, ...limits })`,
no `env`); `src/process.ts:48` (inherits parent env when `options.env`
absent); contract `docs/ARCHITECTURE.md:544-546` (“all orchestrator Git
execution runs scrubbed with the worktree pinned”).

Coordinating reproduction:

```text
process.env.GIT_DIR=/tmp/adv12-verify/victim/.git
process.env.GIT_WORK_TREE=/tmp/adv12-verify/victim
await runBoundedCommand(["printenv","GIT_DIR"], repo, limits)
→ "/tmp/adv12-verify/victim/.git\n" (leak: YES)
```

A stale/poisoned operator export (the accidental half of #12’s threat model)
would steer any git subprocesses spawned by the harness (`workspace-write`
implement/remediate/verify) or by configured verification/preflight commands
while validation itself stays scrubbed. No live-model wrong-repo write was
attempted, so DEFECT, not BLOCKER.

Required correction: scrub repository-selection variables (reuse
`executionGitEnv()`) for harness spawns and bounded-command spawns,
preserving identity/transport vars; add regression tests asserting scrubbed
inheritance.

FOLLOW_UPs from the adversary (no action required for #12): `WAITING_FOR_OWNER`
resume with no decision bumps `updatedAt` before throwing; strengthened-policy
resume conservatively drops a concurrently posted decision; check→use windows
rely on no untrusted writer in the final window (out of scope).

## Reconciliation: R12-01..R12-08 against iteration 4

All eight prior findings are **closed** on `3c34a38` (high confidence, isolated
runtime evidence plus suite):

| ID | Prior failure | Iteration-4 evidence | Status |
| --- | --- | --- | --- |
| R12-01 | Git metadata redirects into another repo (commondir, core.worktree, HEAD-only) | `src/git-identity.ts:55-68,141-160` Git-authoritative identity in locked env (`src/git-env.ts:43-60`); `src/paths.ts:129-233` marker/shape pre-filter. Tests `tests/paths.test.ts:858-895` (forged commondir, core.worktree, HEAD-only) pass; hostile-env `940-1011` pass; coordinator confirmed local `core.worktree` plant fails validation closed | Closed |
| R12-02 | Existing/persisted worktrees lack identity validation | `src/git-identity.ts:200-242` exact expected path, `lstat` symlink/dir, `realpath===path`, topLevel equality, commonDir equality, branch, registration; enforced for fresh + pre-existing (`src/runner.ts:356-361`) and before each commit (`:449,:504`) and finalization (`:704`). Tests `:1013-1062` (symlink blocked pre-harness, sentinel absent) and `:1064-1112` (metadata retarget blocks commit, decoy rev-count unchanged) pass | Closed |
| R12-03 | Path-mismatch recovery bypasses owner gate | `src/runner.ts:176-192` throws `InvalidRepositoryPathError` before `getIssue`/save; no `block()`/comment; byte-identical checkpoint. Test `:645-710` restores WAITING with `pendingDecision` intact, `implement` never called | Closed |
| R12-04 | Finalization accepts ancestor substitution | `WorktreeBinding{root,dev,ino}` (`src/git-identity.ts:183-191`), never re-derived (`src/finalize.ts:18-35`), re-proved at every guard (`src/paths.ts:334-387`, `src/runner.ts:707-853`). Coordinator probe: rename-replace `movable/wt` → symlink to `replacement` rejected with “directory identity changed”; record swap-to-symlink rejected, victim byte-identical | Closed |
| R12-05 | Direct refinement bypasses validation | `src/refinement.ts:32-35` service owns admission (`normalizeConfigPaths` + print before `getIssue`/harness). Test `tests/refinement.test.ts:242-256` rejects invalid repo with `fetched==0` | Closed |
| R12-06 | Rejected resume causes GitHub mutation | `checkResumePaths` throws before any adapter use; tests `tests/paths.test.ts:549-578,610-643` assert `fetchedIssues==[]`, `comments==[]`, `harnessCalls==[]` plus byte-identical bytes | Closed |
| R12-07 | Contained traversal normalized not rejected | `src/paths.ts:239-241` rejects raw `..` before normalization. Coordinator probe: `docs/../docs/BACKLOG.md` and `../repo/docs/BACKLOG.md` both rejected | Closed |
| R12-08 | Trailing-separator leaf-symlink bypass | `src/paths.ts:96` strips trailing `/` before leaf `lstat`. Coordinator probe: `alias` and `alias/` both rejected as symlink | Closed |

## Acceptance and attack coverage (iteration 4)

| Area | Assessment |
| --- | --- |
| Valid relative/contained absolute records | Accepted, canonicalized |
| Outward traversal, absolute escapes, sibling-prefix | Rejected |
| Raw contained traversal (`docs/../docs/...`) | Rejected (contract now enforced) |
| Leaf/ancestor/dangling record symlinks, missing, dir/FIFO/unreadable | Rejected |
| Trailing-slash repo alias | Rejected (both forms) |
| Forged `.git`/commondir/gitdir/back-pointer, oversized pointer, HEAD-only, bare, subdir | Rejected |
| Local `core.worktree` plant at validation | Rejected (fails closed) |
| Hostile `GIT_*`/global config at validation | Ignored correctly |
| Pre-created symlink/foreign/file worktree, branch mismatch | Blocked pre-harness, no sentinel |
| In-window metadata retarget before commit | Blocked, decoy unchanged |
| Resume mismatch/legacy | Local throw, zero GitHub calls, byte-identical |
| Owner-gate restore | Preserved, no implement |
| Finalization ancestor/record substitution | Blocked via dev/ino + re-checks |
| Direct `refineIssue` abuse | Blocked before adapters |
| Orchestrator Git `-c` pin under local `core.worktree` | Ineffective: R12-09 |
| Harness/bounded-command `GIT_*` inheritance | Unscrubbed: R12-10 |

## Proposed bounded remediation (still within #12)

1. **Fix execution pinning (R12-09):** use `--work-tree` or explicit
   `GIT_DIR`+`GIT_WORK_TREE` from validated identity for every orchestrator
   Git invocation; keep locked discovery as authority; regression test with
   dirty victim via local `core.worktree`.
2. **Scrub non-Git spawns (R12-10):** apply `executionGitEnv()` (or a
   documented subset preserving identity/transport) to `CodexCliHarness`
   spawns and `runBoundedCommand`/`runPreflight` paths; regression tests for
   `GIT_DIR`/`GIT_WORK_TREE` non-inheritance.
3. **Align docs:** correct `src/git-env.ts:62-68` comment and
   `docs/ARCHITECTURE.md:544-546` to describe the actual pin/scrub boundary
   (which processes are pinned vs scrubbed).
4. **Evidence:** rerun all four baseline checks, establish a new candidate
   SHA, and repeat both fresh reviews (independent + adversarial) on that SHA.
   No implementation changes or owner acceptances were made during this review.

## Limitations

- macOS (darwin arm64, git 2.49.0, node v25.3.0) only; Linux unverified.
- Fake GitHub/harness/git/verify adapters; no live remote publication or real
  model execution.
- Deterministic substitutions only; concurrent hostile TOCTOU races remain
  outside #12’s scope (adversary FOLLOW_UP-3).
- `PATH`-shimmed `git`, hooks/ssh config, and operator-compromised global
  identity remain outside the threat model.
- Full `pnpm test` showed one flaky `lock-hardening` timeout pair on first
  run, green on rerun and in isolation; not attributed to #12 without further
  evidence.
- Earlier review closure was reconciled against the supplied iteration-3
  report’s eight IDs, but both sessions assessed the entire current candidate
  afresh; new DEFECTs are independent of that report.
