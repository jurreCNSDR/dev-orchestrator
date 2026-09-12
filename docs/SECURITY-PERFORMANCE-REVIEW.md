# Security and Performance Review

Date: 2026-09-12  
Scope: repository plus controlled local checks  
Status: audit complete; remediation is intentionally separate

## Executive summary

The application is a local CLI control plane with a small attack surface but high consequence for the target repository: it can execute commands, write an issue worktree, modify GitHub issues/comments/PRs, push branches, and persist workflow evidence. The existing workflow has good evidence-boundary and recovery controls, and the baseline checks are green. The highest-priority hardening work is around process admission, resource bounds, and state/output handling.

No production credentials, production repositories, or live mutating GitHub operations were used during this review.

## Baseline and evidence

- Worktree was clean at review start.
- `pnpm lint`: passed.
- `pnpm typecheck`: passed.
- `pnpm test -- --run`: passed; 9 files and 53 tests.
- `pnpm build`: passed.
- The integration suite exercises dirty-worktree recovery, SHA evidence boundaries, finalization interruption, push interruption, and PR reuse.
- `pnpm audit --prod` could not complete because the sandbox could not resolve `registry.npmjs.org` (`ENOTFOUND`). Dependency status is therefore unverified, not clean.
- No live GitHub benchmark was run because no safe test-repository/token context was supplied.

## Findings

### SEC-01 — Concurrent invocations can both enter a run

Severity: High  
Confidence: Confirmed by code inspection  
Evidence: `WorkflowRunner.runIssue()` and `runNext()` call `assertNoActiveRun()` and only save the initial state afterward (`src/runner.ts:70-98`). `StateStore.save()` is an atomic file replacement but not a compare-and-swap or lock (`src/state.ts:19-30`).

Two CLI processes can both observe no active run, create separate worktrees/branches, and then race to overwrite the single state file. The result can be split-brain execution, lost evidence, duplicate GitHub mutations, or publication from a state record belonging to the other run.

Remediation: add an OS-level lock for the state file/run admission, hold it for the active process, and make stale-lock recovery explicit and conservative. Add integration tests that start two runners concurrently and prove only one reaches execution.

### SEC-02 — Verification and preflight commands have no timeout or output/resource bound

Severity: High  
Confidence: Confirmed by code inspection  
Evidence: `execaCommand()` is called without a timeout in `src/preflight.ts:47-55` and `src/verify.ts:9-21`; command output is retained in memory and state (`src/types.ts:125-134`, `src/runner.ts:782-790`).

A configured command can hang indefinitely, consume unbounded CPU/memory, or emit enough output to inflate the JSON state and status/log surface. Because these commands run inside the target worktree context, a compromised dependency or repository script can also perform arbitrary local actions.

Remediation: validate per-command timeout/output limits, apply them to preflight and verification, truncate stored/logged output with an explicit marker, and document that configured commands are trusted owner-controlled code. Prefer argv-based execution for commands that can be represented without a shell.

### SEC-03 — Local state has no schema validation, size limit, or integrity protection

Severity: Medium  
Confidence: Confirmed by code inspection  
Evidence: `StateStore.load()` casts parsed JSON directly to `RunState` (`src/state.ts:10-16`); `save()` serializes the complete state without bounds (`src/state.ts:19-25`).

Corrupt, stale, manually edited, or unexpectedly large state can be accepted until a later operation fails. The file contains issue content, plans, findings, command output, owner decisions, paths, and repository metadata. It is not a secret store, but accidental disclosure and tampering are not surfaced to the operator.

Remediation: validate loaded state with a versioned Zod schema, reject unknown/incompatible versions conservatively, enforce field/collection/output limits, set restrictive file permissions where supported, and expose a clear recovery path for invalid state. Do not claim cryptographic integrity unless a key-management decision is made.

### SEC-04 — Repository/config paths are not constrained to an intended workspace

Severity: Medium  
Confidence: Confirmed by code inspection  
Evidence: `repositoryPath`, `backlogPath`, `changelogPath`, and `--config` are resolved and used directly (`src/config.ts:20-57`, `src/cli.ts:17`, `src/git.ts:16-29`, `src/finalize.ts:48-50`).

This is appropriate for an explicitly operated local tool, but a malicious or accidentally wrong config can make Git commands, harnesses, and finalization target an unrelated repository or arbitrary files. Relative record paths are not checked to remain under `repositoryPath`; symlink behavior is also not explicitly checked.

Remediation: resolve and validate the configured repository root, require the target to be a Git worktree, enforce backlog/changelog containment beneath that root, reject symlinked record targets unless explicitly allowed, and print a normalized target summary before any write-capable phase.

### SEC-05 — GitHub decision and PR reconciliation scan entire collections on every request

Severity: Medium  
Confidence: Confirmed by code inspection  
Evidence: `latestDecision()` paginates all issue comments and filters locally (`src/github.ts:71-95`); `findOpenPullRequestForIssue()` paginates all open PRs and scans locally (`src/github.ts:98-109`). Watch mode repeats decision polling through `waitForDecision()` (`src/runner.ts:741-749`).

Latency and API usage scale with total comments/open PRs rather than the target issue. A large repository can make resume/watch slow and increase rate-limit risk. The same PR lookup also runs during preflight and finalization.

Remediation: use server-side issue/PR search where semantics remain safe, request bounded recent comments when possible, pass `since` into the API query if supported, cache immutable/recent observations per run, and add rate-limit/backoff handling with bounded retries.

### PERF-01 — Workflow stages perform repeated full diffs and serial checks

Severity: Medium  
Confidence: Confirmed by code inspection  
Evidence: special verification recalculates `HEAD` and changed files for each loop (`src/runner.ts:430-441`), review recalculates the full diff for each review kind (`src/runner.ts:500-512`), and configured verification commands run serially (`src/verify.ts:9-24`).

For large repositories or multiple review gates, the same Git data and validation work is repeated. Serial validation increases wall-clock time, although it preserves simpler failure semantics and avoids competing resource-heavy checks.

Remediation: cache SHA-scoped diff/file-list results during a stage, invalidate on every commit, and measure whether independent validation commands can safely run with a bounded concurrency limit. Keep security-sensitive gates serialized unless evidence supports concurrency.

### PERF-02 — Prompt/state/publication payloads are unbounded

Severity: Medium  
Confidence: Confirmed by code inspection  
Evidence: issue bodies and generated plans are interpolated into prompts (`src/prompts.ts`), complete command output is stored in `CommandCheck.output`, and review findings/owner decisions accumulate in `RunState`.

Large issues, diffs, command logs, or repeated remediation cycles can increase harness context, JSON read/write cost, and memory use. This is both a performance risk and a potential data-exposure amplifier.

Remediation: define bounded sizes for issue text, diffs, command output, findings, and state history; summarize or archive oversized evidence; include truncation metadata; and measure prompt construction and state-save latency using synthetic small/medium/large fixtures.

### SEC-06 — Dependency advisory status remains an evidence gap

Severity: Unclassified until verified  
Confidence: Unverified  
Evidence: `pnpm audit --prod` failed at the network layer with `ENOTFOUND registry.npmjs.org`.

The lockfile and direct dependencies were inspected, but no advisory conclusion can be drawn without registry or equivalent advisory data.

Remediation: rerun `pnpm audit --prod` and a lockfile-aware advisory scanner in a network-enabled environment; record tool/date/results and review transitive dependencies before release.

## Positive controls observed

- Git and Codex subprocess arguments are generally passed as argv arrays; untrusted issue values are not directly interpolated into Git argv.
- Harness output is validated with stage-specific Zod schemas.
- Planning/review harness stages request read-only sandbox modes, and the runner checks worktree cleanliness afterward.
- Review and verification records are tied to exact SHAs.
- Finalization restricts dirty files to configured records and validates generated contents before commit.
- Resume logic refuses ambiguous partial implementation writes and retries recorded final SHAs.
- Refinement has an explicit confirmation and optimistic issue-body check before updating GitHub.

## Performance measurement plan

The remediation phase should add repeatable measurements rather than optimize from intuition:

1. Benchmark backlog parsing and state save/load at 10, 100, and 1,000 issues/findings.
2. Benchmark GitHub adapter behavior with synthetic comment/PR collections and record API request counts, elapsed time, and payload sizes.
3. Benchmark prompt construction and diff handling at 10 KB, 1 MB, and 10 MB inputs.
4. Benchmark a fixture workflow with one review, security plus independent review, and one remediation cycle.
5. Set provisional limits for command duration, output bytes, state bytes, diff bytes, polling interval, and API retries based on observed behavior.

## Prioritized remediation backlog

1. **P0 / release hardening:** prevent concurrent active runs with a lock and conservative stale-lock recovery; add race tests.
2. **P0 / execution safety:** add command timeouts, output caps, and bounded retries; test hanging and noisy commands.
3. **P1 / state safety:** add versioned state validation, size limits, restrictive permissions, and invalid-state recovery tests.
4. **P1 / target safety:** validate repository/record path containment and symlink behavior before creating worktrees or writing records.
5. **P1 / GitHub performance:** bound/correct comment and PR lookup, add rate-limit-aware retries, and cache per-run observations.
6. **P2 / workflow performance:** cache SHA-scoped Git computations and evaluate bounded validation concurrency.
7. **P2 / supply chain:** rerun advisory scans in a network-enabled environment and establish a recurring dependency review check.

## Review limitations

- No live GitHub API behavior was exercised.
- No Codex CLI invocation was run against a real target repository.
- No OS-level CPU/memory profiler was applied to long-running production-like workloads.
- Dependency advisories could not be queried from the restricted network environment.
