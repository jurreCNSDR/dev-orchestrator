# Issue #12 — iteration 6 review

Date: 2026-09-23

## Verdict

**PASS (no BLOCKER, no DEFECT).** Two fresh reviews over the full diff each
passed the candidate: the independent correctness review found zero BLOCKERs
or DEFECTs (3 FOLLOW_UPs); the separate adversarial security review found
zero BLOCKERs or DEFECTs (4 FOLLOW_UPs). All four iteration-5 findings
(F12-01..F12-04) are closed with reproduced evidence below.

- Issue: https://github.com/jurreCNSDR/dev-orchestrator/issues/12
- Candidate: `c070816c6f4ab18b9c1e5ee01aab2c4397e58b26`
- Base: `82e71b39727b2ca67cf0f477aa72def009708182`
- Scope: complete issue implementation (all five commits: `8f764fc`,
  `75fb5e1`, `3c34a38`, `5b53226`, `c070816` — the last binds `--git-dir`,
  validates before creation with rollback, parses standard worktree fields,
  and routes record-IO errors to BLOCKED handoffs).
- Branch at review: `issue/12-path-boundaries`.
- `git status --short` at review: only untracked non-candidate files
  (`CLAUDE.md`, `docs/ISSUE-12-ITERATION-3/4/5-REVIEW.md`); this report is
  likewise untracked and is not part of the candidate.
- Both reviewers worked in separate fresh subagent contexts without reading
  prior review reports and formed findings from the committed code directly;
  the coordinator then consolidated without re-probing (both reviewers
  independently reproduced the load-bearing mechanics with matching results).
- This report records evidence about the candidate; it does not change product
  policy or authorize publication or merge.

## Validation (on the committed candidate SHA)

| Check | Result |
| --- | --- |
| `pnpm lint` (via `npm exec --yes --package=pnpm@10.15.1 -- pnpm lint`) | Passed |
| `pnpm typecheck` | Passed |
| `pnpm build` | Passed |
| `pnpm test` run 1 (pre-commit, no code change since) | 154 passed, 1 failed (`tests/process-hardening.test.ts` combined-overflow: `termination-unconfirmed` instead of `output-limit` under full-suite load) |
| `pnpm exec vitest run tests/process-hardening.test.ts --no-cache` (isolated) | Passed: 8 tests |
| `pnpm test` run 2 (rerun, no code change) | Passed: 15 files, 155 tests |
| `git diff --check` | Passed |
| Independent reviewer focused run (`paths`, `git-env`, `finalize`, `refinement`) | Passed: 4 files, 70 tests |
| Independent reviewer focused run (`workflow.integration`) | Passed: 1 file, 15 tests |

The single full-suite failure is the same class as the iteration-4
`lock-hardening` flake: a process-group termination race under parallel
load (`termination-unconfirmed` pre-empting the `output-limit` failure),
green in isolation and on rerun with no code change. `src/process.ts` is
untouched by this candidate. Recorded so a future run does not silently
ignore flakiness.

## Independent correctness review (fresh context)

Verdict: **PASS** — no BLOCKER or DEFECT; 3 FOLLOW_UPs.

The reviewer mapped all seven behavior areas to implementation + tests and
reproduced three mechanics on disposable `/tmp` fixtures with real git:

- **R1 — `.git`-pointer swap after last re-proof (pin holds):** file-shape
  swap repointing at a victim; unpinned `git rev-parse HEAD` followed the
  victim (`cd188be…`), pinned `--git-dir=<admin> --work-tree=<wt>` reads
  stayed on the validated worktree (`73d7927…`), `status` showed only local
  files.
- **R2 — symlinked creation parent:** `createIssueWorktree` rejected with
  `InvalidRepositoryPathError` (symlink ancestor) before fetch; outside dir
  empty, no branch, no registration.
- **R3 — locked/prunable/bare tolerance:** `locked <reason>` sibling,
  `prunable <reason>` stale sibling, and bare-repo linked worktree all
  resolved via `resolveRepositoryPaths`.

## Adversarial security review (separate fresh context)

Verdict: **PASS** — no deterministic wrong-repository write or
publication-integrity break demonstrated. All probes blocked with victim
fixtures byte-identical.

Probe highlights (disposable fixtures, real git only):

1. **`.git` swap file→file and file→dir**, staged before re-proofs and at
   the final-verify→commit and commit→push seams: all pinned reads/writes
   stayed bound (`headSha`, `workingTreeFiles`, `commitAll` → original repo,
   push → correct origin, victim origin branchless); every re-proof blocked
   with `InvalidRepositoryPathError`.
2. **`core.worktree` plants + `GIT_*` poisoning** (env and global/system
   config): scrubbed env confirmed empty of selection overrides; discovery
   ignored hostile global config; pinned reads unchanged.
3. **Forged admin dirs, symlink leaves/records/ancestors, traversal
   variants, bare/subdir admission:** all rejected with the documented
   messages.
4. **Symlinked creation parent:** rejection before any mutation; no outside
   files, branches, or registrations.
5. **Record swap-to-symlink/dir/delete, worktree rename-replace,
   stale/locked siblings:** all blocked; selected-worktree validation
   independent of sibling metadata.
6. **Resume mismatch/legacy:** throw before any adapter call, checkpoint
   byte-identical (sha256-compared).

## Consolidated findings (coordinator)

No BLOCKERs or DEFECTs. The seven FOLLOW_UPs below are non-blocking
hardening outside the #12 boundary contract, recorded for owner triage.
The most material is AU-1 (resume ignores `repository`/`baseBranch`).

### Correctness FOLLOW_UPs (3)

- **CU-1 — `repositoryPath` dot-suffix (`repo/.`) follows the leaf symlink
  before validation (`src/paths.ts:101`).** Downstream uses the canonical
  path plus Git identity, so this is safe, but the strict "not a symlink"
  policy reads inconsistently. Future: strip trailing `/.` or `lstat` the
  lexical parent.
- **CU-2 — `completePendingRemediation` calls `harness.remediate(cwd)`
  without a fresh `requireWorktree` (`src/runner.ts:510-531`).**
  Acceptance is still gated by the pre-commit re-proof, and harness
  containment is the sandbox's job. Future: re-prove before `remediate`.
- **CU-3 — 4MB worktree-list cap with no pruning (`src/git-identity.ts:34`).**
  Fail-closed and documented; acceptable at v0.0.1 scale (≈40k entries).
  Future: `git worktree prune` maintenance or per-path registration proof.
  (Note: the owner earlier asked for a true prune fix; the committed
  candidate ships the cap only — see Limitations.)

### Adversarial FOLLOW_UPs (4)

- **AU-1 — Resume compares paths but not `repository` (`owner/repo`) or
  `baseBranch` (`src/runner.ts:196-212`).** Changing `repository` with
  identical paths proceeds to GitHub reads/writes against the wrong remote
  (filesystem writes stay bound). Future: persist and compare `repository`
  + `baseBranch` in `checkResumePaths` before any adapter call.
- **AU-2 — Swap-and-swap-back across the verification window leaves no
  trace.** Harness/verification `cwd` follows the swap while the
  orchestrator pin stays; restoring before the post-verify re-proof taints
  verification evidence without any wrong-repo write. Outside the live-race
  scope. Future: record `.git` identity across the window and block on
  change.
- **AU-3 — Duplicate admin dir under the trusted common dir passes
  validation.** Requires write access to `base/.git/worktrees` (no
  privilege escalation), but an expected-admin-dir-name check
  (`base-issue-N`) would tighten it.
- **AU-4 — `parentSha` returns `"HEAD^"` on unborn HEAD
  (`src/git.ts:136-139`).** Harmless in current flows; fix to check
  `exitCode`/`failure` and return `null`.

## Reconciliation: F12-01..F12-04 against candidate `c070816`

All four iteration-5 findings are **closed** (high confidence: two isolated
reviewers' runtime evidence plus the 155-test suite).

| ID | Prior failure | Iteration-6 evidence | Status |
| --- | --- | --- | --- |
| F12-01 | `.git`-pointer swap after last identity proof redirects commits/push | `--git-dir` + `--work-tree` on every orchestrator invocation (`src/git-env.ts:93-95`, `src/git.ts:22-24`); re-proof after final verification (`runner.ts:789`) and before push (`:922`); both reviewers' swap probes stayed bound and blocked | Closed (swap-and-swap-back evidence-taint noted → AU-2) |
| F12-02 | Worktree creation under symlinked parent writes outside before rejection | Destination proof before `mkdir`/fetch/`add` (`src/git.ts:47-78`); rollback on post-creation failure (`runner.ts:390-392`); local (zero-GitHub-call) rejection (`:376-378`); both reviewers reproduced empty outside/branch/registration | Closed |
| F12-03 | Standard locked/prunable entries reject valid repositories | `locked`/`prunable` bare-or-with-reason accepted, bare-without-HEAD allowed, unknown tokens fail closed (`src/git-identity.ts:111-143`); 4MB cap (`:34`); live-git locked/stale/bare suites pass (`tests/paths.test.ts:953-1081`) | Closed (no-pruning caveat → CU-3) |
| F12-04 | Finalization record-IO errors bypass BLOCKED handoff | `InvalidRepositoryPathError` at `src/finalize.ts:96-110`; outer + inner BLOCKED conversion (`runner.ts:748-756,834,841`); tamper integration test passes | Closed |

## Acceptance and attack coverage (iteration 6)

| Area | Assessment |
| --- | --- |
| Valid relative/contained-absolute records | Accepted, canonicalized |
| Outward/nested/bare-`..` traversal, sibling-prefix, encoded `..`, absolute escapes | Rejected pre-normalization |
| Symlink repo leaf incl. `alias/`; symlink record/ancestor; missing/dir/FIFO/unreadable | Rejected |
| Forged `.git`/commondir/gitdir/back-pointer, oversized pointer, HEAD-only, bare, subdir | Rejected at admission/validation |
| Local `core.worktree` plant; hostile `GIT_*`/global config at validation/execution | Blocked/fixed; suites pass |
| Foreign/unregistered/symlink/subdir/detached worktrees; branch mismatch | Blocked |
| In-window `.git`/metadata swap before a re-validation point | Blocked, decoy unchanged |
| `.git` swap after the last re-proof (final verification → commit → push) | Bound reads/writes hold; re-proofs block |
| Worktree creation under symlinked parent | Rejected before mutation; rollback on post-creation failure |
| Locked/stale sibling worktree registrations | Tolerated; selected worktree validated independently |
| Bare-repo linked worktrees | Accepted |
| Resume mismatch/legacy | Local throw, zero adapter calls, checkpoint byte-identical |
| Resume with changed `repository`/`baseBranch`, same paths | **Proceeds: AU-1 (FOLLOW_UP)** |
| Finalization ancestor/record substitution | Blocked, records byte-identical |
| Record-IO error handling path | BLOCKED handoff |

## Limitations

- macOS (darwin, git 2.49.0) only; Linux unverified.
- Fake GitHub/harness adapters; no live remote publication or real model
  execution. Actual commits/pushes were confined to disposable local
  repositories.
- Deterministic staged swaps only; winning a live TOCTOU race remains out
  of scope (swap-and-swap-back noted as AU-2).
- `PATH`-shimmed `git`, hooks/ssh config, and operator-compromised global
  identity remain outside the threat model.
- The owner's earlier "true fix now" direction for the registry cap (prune
  or per-path validation) is **not** in this candidate — only the 4MB cap
  shipped. Reviewers judge the cap acceptable for v0.0.1; the durable fix
  belongs in a follow-up ticket alongside AU-1.
- Full `pnpm test` showed one `process-hardening` timing-sensitive failure
  on first run, green in isolation and on rerun with no code change;
  `src/process.ts` is untouched by this candidate.
- No implementation edits or commits were made during review. Baseline
  checks were run pre-commit on identical content and bound to `c070816`
  as recorded above.
