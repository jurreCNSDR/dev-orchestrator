# Issue #12 — iteration 3 review

Date: 2026-09-17

## Verdict

**Changes required.** Both the fresh independent correctness review and the
separate adversarial security review failed. Baseline checks pass, but isolated
probes reproduced boundary violations that the existing tests do not detect.

- Issue: https://github.com/jurreCNSDR/dev-orchestrator/issues/12
- Candidate: `75fb5e14b4ae48a2a317931f1ab35e63dcf94480`
- Base: `82e71b39727b2ca67cf0f477aa72def009708182`
- Scope: complete issue implementation, including both implementation commits.
- Candidate working tree was clean during review and validation.
- Reviewers used separate fresh contexts without earlier review conclusions.
- This report records evidence about the candidate; it does not change product
  policy or authorize remediation, publication, or merge.

## Validation

| Check | Result |
| --- | --- |
| `pnpm lint` | Passed |
| `pnpm typecheck` | Passed |
| `pnpm test` | Passed: 14 files, 121 tests |
| `pnpm build` | Passed |
| `pnpm exec vitest run tests/paths.test.ts tests/workflow.integration.test.ts --no-cache` | Passed: 2 files, 40 tests (independent reviewer) |
| `git diff --check 82e71b39727b2ca67cf0f477aa72def009708182 75fb5e14b4ae48a2a317931f1ab35e63dcf94480` | Passed (independent reviewer) |

Probes used disposable local repositories, local Git remotes, and fake
GitHub/harness adapters. The security reviewer demonstrated actual local Git
metadata mutations, fake-harness sentinel writes, and finalization record writes
in unrelated fixture destinations. No live GitHub mutations or real model/harness
execution were used.

The coordinating review reran the independent probe script and confirmed the
owner-gate bypass, resume comment, existing-worktree symlink redirection,
`core.worktree` redirection, invalid Git marker acceptance, direct refinement
validation gap, and normalized traversal acceptance.

## Consolidated findings

All findings below remain **open**, with high confidence from isolated runtime
reproduction. Line references refer to the candidate SHA.

### R12-01 — Git metadata can redirect operations into another repository

Classification: **BLOCKER**. Severity: **High**.

Evidence: `src/paths.ts:129–137`; mutation path `src/git.ts:23–30`.

The directory-form `.git` check accepts a regular `.git/HEAD` without proving
Git's effective repository or worktree identity. The stronger checks for a
file-form `.git` marker do not apply here.

Reproduction:

1. Create separate fixture repositories A and B.
2. Write B's absolute `.git` path into `A/.git/commondir`.
3. Validate A with `resolveRepositoryPaths()`; validation succeeds.
4. Invoke production `createIssueWorktree()` from A with a disposable local
   origin.
5. Observe the new branch and worktree admin directory created inside B's Git
   metadata.

Related probes accepted a repository whose `core.worktree` points at B, and a
non-repository containing only `.git/HEAD` plus the configured record files.

Required correction: establish effective Git top-level/admin/common-directory
identity and reject unsupported redirection before mutations. A `.git/HEAD`
existence test is insufficient.

### R12-02 — Existing and persisted issue worktrees lack identity validation

Classification: **BLOCKER**. Severity: **High**.

Evidence: `src/runner.ts:309–342`, `src/runner.ts:368–379`,
`src/runner.ts:983–986`; resume comparison `src/runner.ts:154–167`.

Worktree reuse depends on pathname existence. It does not prove canonical
location, association with the configured repository, or expected branch.

Reproduction:

1. Pre-create A's expected issue-worktree path as a symlink to unrelated B.
2. Run the issue with fake adapters.
3. Observe the implementation harness invoked through the symlink into B.

A second reproduction saved schema-valid state with matching configured
`resolvedPaths` but a `worktreePath` pointing at B. Resume also invoked the
implementation harness there. Sentinel files written by the fake harness
confirmed both redirections.

Required correction: validate existing, created, and resumed worktrees against
the configured repository and run before use. Include canonical path, common
directory/registration, and branch checks; cover publication retries as well.

### R12-03 — Path mismatch recovery can bypass a pending owner decision

Classification: **BLOCKER**. Severity: **High**.

Evidence: `src/runner.ts:162–170`, `src/runner.ts:209–238`,
`src/runner.ts:869–871`.

Path mismatch handling overwrites the original workflow stage with `BLOCKED`.
Later recovery infers `IMPLEMENTING` from the presence of a plan and skips the
`WAITING_FOR_OWNER` decision handler.

Reproduction:

1. Save a legitimate `WAITING_FOR_OWNER` run with a `NEEDS_OWNER` plan and a
   pending decision.
2. Resume with another valid repository path; observe `BLOCKED`.
3. Restore the original configuration and resume as the handoff instructs.
4. Observe implementation invoked without `latestDecision()` and with no owner
   decision recorded.

Required correction: preserve the exact interrupted stage and pending decision.
A local configuration rejection must not erase the workflow checkpoint. Restoring
configuration must return to the original owner gate.

### R12-04 — Finalization accepts substitution of a worktree ancestor

Classification: **BLOCKER**. Severity: **High**.

Evidence: `src/paths.ts:316–339`; `src/finalize.ts:97–109`,
`src/finalize.ts:125–140`.

Each guard re-resolves `worktreeRoot` and treats its current canonical destination
as authoritative, without comparing it to the previously approved destination.

Reproduction:

1. Validate records beneath `movable/worktree`.
2. Prepare a separate `replacement/worktree` with matching initial records.
3. Rename `movable` and replace it with a symlink to `replacement`.
4. Invoke production `applyFinalizationRecords()` with the original paths.
5. Observe backlog and changelog writes in the replacement tree.

The substitution completed before application began: this was not a concurrent
race. The probe establishes record-application impact, not remote publication.

Required correction: retain an independently established canonical worktree
binding through preparation/application and reject changes to it at guard points.
Do not redefine the trusted root from the substituted path.

### R12-05 — Direct refinement bypasses operational path validation

Classification: **DEFECT**. Severity: **Medium**.

Evidence: `src/config.ts:63–66`, `src/cli.ts:47–53`,
`src/refinement.ts:25–39`.

`loadConfig()` validates YAML/schema only. The CLI normalizes refinement paths,
but the exported `refineIssue()` service does not. Calling it directly with an
invalid repository and escaping record path still fetched the issue and invoked
the fake refinement harness.

Required correction: ensure operational service entry points share validation,
rather than relying on a CLI caller. Preserve read-only status/recovery access
where appropriate; clarify the loading-versus-operational validation contract.

### R12-06 — Rejected resume configuration causes a GitHub mutation

Classification: **DEFECT**. Severity: **Medium**.

Evidence: `src/runner.ts:163–170`, `src/runner.ts:869–871`;
`tests/paths.test.ts:562–569`.

A resume mismatch calls `block()`, which posts a GitHub comment through the
currently configured client. This was observed with fake adapters and conflicts
with the issue's no-GitHub-mutation requirement for rejected paths. The existing
mismatch test explicitly expects this comment.

Required correction: produce a local rejection/handoff until target validation
succeeds. Assert zero GitHub calls on mismatch and legacy-path rejection, while
preserving the original checkpoint as required by R12-03.

### R12-07 — Contained traversal is normalized instead of rejected

Classification: **DEFECT**. Severity: **Low**.

Evidence: `src/paths.ts:226–231`; documented policy
`docs/ARCHITECTURE.md:534–538` and `workflow.example.yml:2–5`.

Both `docs/../docs/BACKLOG.md` and `../repo/docs/BACKLOG.md` were accepted when
they normalized inside the configured repository. No outside write was shown
with these inputs, but the explicit traversal-rejection contract is not met.

Required correction: reject raw `..` components before normalization, or obtain
an explicit policy decision to permit contained traversal and align the contract.

### R12-08 — Trailing separator bypasses repository-leaf symlink rejection

Classification: **DEFECT**. Severity: **Low**.

Evidence: `src/paths.ts:91–108`; documented policy
`docs/ARCHITECTURE.md:535–536`.

For `alias -> repo`, an absolute `repositoryPath` ending in `alias` was rejected,
but `alias/` was accepted. The trailing slash causes directory resolution through
the symlink before the leaf inspection. The accepted result is canonicalized;
this probe alone did not show writes outside the returned canonical root.

Required correction: handle trailing separators consistently before inspecting
the repository leaf, preserving explicitly supported platform path aliases.

## Acceptance and attack coverage

| Area | Assessment |
| --- | --- |
| Valid relative/contained absolute records | Accepted |
| Outward traversal, absolute escapes, sibling-prefix collisions | Rejected in tested cases |
| Leaf/ancestor/dangling record symlinks and missing descendants | Rejected in tested contained paths |
| Missing, unreadable, directory, FIFO records | Rejected |
| Genuine linked worktree | Accepted |
| Unrelated main-repo `.git` pointer, forged outside admin directory, incorrect backlink | Rejected |
| Bounded references | 4096-byte valid padded pointer accepted; 4097-byte references rejected |
| Symlink/FIFO reference files | Rejected |
| Main-repository and execution-worktree identity | Incomplete: R12-01, R12-02 |
| Normalized path visibility | Configured records/root printed; execution worktree not proven canonical |
| Resume rejection and recovery | Incomplete: R12-03, R12-06 |
| Finalization leaf/records-directory outside swaps | Rejected in tested cases |
| Finalization root-ancestor substitution | Accepted: R12-04 |
| Partial record application/retry | Existing tests and isolated probe passed |
| Traversal and repository-leaf policy | Incomplete: R12-07, R12-08 |

## Proposed bounded remediation

The findings span several security boundaries. Resolve them as coordinated
slices within #12, rather than accumulating additional isolated path heuristics:

1. **Repository/worktree identity:** R12-01, R12-02, R12-04. Recommend bounded,
   read-only Git discovery with controlled repository-selection environment,
   consistent identity validation at use sites, and a stable canonical binding
   through finalization. Preserve current worktree placement.
2. **Recovery and service admission:** R12-03, R12-05, R12-06. Preserve the exact
   saved stage on configuration rejection, keep rejection local, and validate
   operational service entry points before adapters run.
3. **Policy consistency:** R12-07, R12-08. Enforce the already documented raw
   traversal and leaf-symlink policy with focused regression fixtures.
4. **Evidence:** add regression tests for the demonstrated failures, run all four
   baseline checks, establish a new candidate SHA, and repeat both fresh reviews.

The choice to replace filesystem-only Git identity inference and any durable
identity/recovery contract changes should be surfaced to the owner before
implementation, consistent with `AGENTS.md`. No implementation changes or owner
acceptances were made during this review.

## Limitations

- Runtime probes were on macOS; Linux behavior remains unverified.
- GitHub and harness adapters were fake; no live remote publication was tested.
- General filesystem sandboxing and concurrent hostile swaps remain outside
  #12's scope. The reproduced redirections above are deterministic and do not
  require winning a concurrent race.
- Earlier review closure was not independently reconciled against a supplied
  earlier report; both sessions assessed the entire current candidate afresh.
- Passing baseline tests does not resolve the open findings or complete #12.
