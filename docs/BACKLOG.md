# Implementation Backlog

This file is the **canonical execution sequence for approved and planned Dev Orchestrator work**.

GitHub issue numbers are immutable identifiers only. They do not encode priority. Work top-to-bottom inside the current release unless hard dependencies clearly allow safe independent work.

The roadmap is intentionally split into two levels:

- **v0.0.1** — issue-backed executable work. These items already exist as GitHub issues.
- **v0.0.2 → v1.0.0** — planned tickets only. They are not GitHub issues yet. Refine/revalidate them before promoting them into executable work.

Later milestones express the current product vision, not an irreversible promise. Real dogfooding may merge, split, reorder or remove planned tickets.

## How to use this file

- The GitHub issue owns executable scope, acceptance criteria, risk and hard dependencies.
- This file owns intended sequencing, release boundaries and future planned tickets.
- Do not duplicate complete issue bodies here.
- Do not create all future GitHub issues up front. Create an issue only when its release is approaching and the ticket can be refined against the repository as it actually exists.
- Durable product/architecture changes belong in `PRODUCT.md` / `ARCHITECTURE.md` before or alongside implementation work.
- A future ticket can be dropped when dogfooding shows that the problem does not exist.
- The owner retains roadmap authority. The orchestrator may propose backlog changes but must not silently add, remove or reprioritize them.

---

# Current focus

Start with:

1. #1 — Establish the deterministic v0.0.1 repository baseline
2. #2 — Add an end-to-end workflow test harness
3. Complete the security/performance hardening issues below before ROI Calculator dogfooding.

The existing prototype code is useful starting implementation, but v0.0.1 is not considered proven until the issue-backed backlog and release-validation gate are complete.

---

# v0.0.1 — Trustworthy single-issue loop

**Outcome:** one repository, one active issue, one Codex-based workflow can reliably turn approved work into a merge-ready PR with deterministic verification, independent review, conservative recovery and owner-controlled merge.

## Foundation

- [x] #1 — Establish the deterministic v0.0.1 repository baseline
- [x] #2 — Add an end-to-end workflow test harness

## Workflow contract

- [x] #8 — Define repository-level workflow defaults and effective policy output

## Operator workflow

- [x] #3 — Support running an explicitly selected GitHub issue
- [x] #4 — Add interactive issue refinement before implementation

## Reliability

- [x] #5 — Make run status and recovery operator-friendly
- [x] #6 — Harden crash-safe finalization and resume behavior

## Security and performance hardening before dogfooding

- [x] #9 — Prevent concurrent workflow runs with an active-run lock
- [x] #10 — Bound preflight and verification command execution
- [x] #11 — Validate and bound persisted workflow state
- [x] #12 — Enforce repository and record path boundaries
- [x] #13 — Reduce GitHub API pagination and polling overhead
- [x] #17 — Follow-up: GitHub lookup robustness gaps from #13 (blocked by #13)
- [x] #14 — Bound prompt, diff, and workflow evidence payloads
- [x] #15 — Establish repeatable dependency advisory validation

Second hardening pass, from the pre-dogfooding audit of the merged v0.0.1 loop. Publication integrity first, then the credential boundary, then the bounds that stop a good run from being wasted:

- [x] #23 — Decide the public-history attribution policy scope
- [x] #35 — Harden public-history attribution gaps from #23 (blocked by #23)
- [x] #24 — Route finalization record failures to a recoverable blocker
- [x] #25 — Detect publication-blocking issue content during preflight (blocked by #23)
- [x] #28 — Keep GitHub credentials out of harness and verification child environments
- [x] #26 — Align the deterministic verification output bound with real command output
- [x] #40 — Fix Codex harness output-schema envelope for strict-schema API (blocks #27)
- [x] #27 — Bound the coding-harness invocation with an explicit timeout
- [x] #29 — Resolve the normalImplementationFlow policy-floor exception
- [x] #30 — Make the authoritative owner-decision account explicit
- [x] #45 — Follow-up: owner-decision account gaps from #30 (blocked by #30)
- [x] #31 — Make near-miss owner-decision replies self-diagnosing
- [x] #32 — Reject unknown run flags and validate state-file placement
- [x] #33 — Render the refinement preview as a line diff
- [ ] #34 — Investigate descendant-detection false positives during dogfooding
- [x] #37 — Make process-termination confirmation event-driven instead of wall-clock polling
- [x] #49 — Refresh CI actions off the deprecated Node 20 runtime

## Release validation

- [ ] #7 — Dogfood the complete v0.0.1 workflow against ROI Calculator (after #9–#15 and #23–#37 are resolved or explicitly owner-accepted)

## v0.0.1 release boundary

```text
rough issue
→ refine if needed
→ run issue / run backlog
→ preflight
→ plan
→ owner gate only for material decisions
→ isolated implementation
→ deterministic checks
→ required independent review
→ bounded remediation
→ final verification
→ merge-ready PR
→ owner inspects diff and merges
```

The release gate requires real ROI Calculator dogfooding, not merely passing unit tests.

---

# v0.0.2 — Unattended single-repository worker

**Outcome:** the reliable v0.0.1 loop can keep working on one repository while the terminal is detached and can consume eligible backlog work sequentially without requiring the owner to babysit the process.

## Planned tickets — not GitHub issues yet

- [ ] Use the first ROI Calculator dogfood runs to classify real failures as orchestrator bugs, workflow/UX friction, model failures, harness/context failures or genuinely missing capabilities before broadening the architecture.
- [ ] Add first-class Playwright-backed browser verification for frontend work, including deterministic user-flow assertions and SHA-bound evidence.
- [ ] Capture useful Playwright failure artifacts (for example screenshots, traces and console/network diagnostics) and expose concise references in status/PR handoff rather than burying them in model output.
- [ ] Refine frontend verification policy so UI-affecting changes can require targeted browser/E2E checks while critical flows such as auth, billing, permissions and publishing can require stricter coverage.
- [ ] After dogfooding establishes the natural seams, reduce `runner.ts` toward workflow coordination by extracting only complex operations with their own invariants/evidence/recovery behavior; avoid one-file-per-step or speculative framework refactors.
- [ ] Run the orchestrator as a detachable local background service while keeping the CLI as the operator surface.
- [ ] Add `attach`, graceful `stop` and safe shutdown behavior without losing durable run state.
- [ ] Add sequential `run --backlog` queue execution with clear stop conditions for owner decisions, blockers and configured limits.
- [ ] Make unattended progress, blockers, owner decisions and PR-ready outcomes visible through GitHub in a phone-friendly form so GitHub/GitHub Mobile can act as the default remote control surface.
- [ ] Introduce first-class session-health events for timeout, repeated failed attempts, stalled progress, context pressure, rate limits and provider usage exhaustion where the harness exposes them.
- [ ] Add bounded runtime/attempt ceilings so an unattended run cannot loop indefinitely.
- [ ] Add post-merge cleanup that removes the issue worktree and implementation branch only after GitHub confirms the owner-approved PR merged, with idempotent recovery after interruption.
- [ ] Produce a compact overnight/session report covering completed PRs, blocked work, owner decisions, verification/review results and unresolved follow-ups.
- [ ] Add restart/reboot recovery for the background service on supported local platforms without automatically resuming ambiguous write state.
- [ ] Dogfood unattended sequential operation across a meaningful ROI Calculator backlog slice before release.

### v0.0.2 release boundary

A user can start the worker, leave the computer, supervise material decisions from GitHub when needed, and return later to browser-verified/otherwise policy-verified PRs or clear blocked handoffs with no hidden branch/worktree debris.

---

# v0.0.3 — Project-defined model classes, routing and hard budgets

**Outcome:** workflow roles stop being coupled to concrete model names. A project can define capability classes, approved primary/fallback models and hard resource ceilings while the orchestrator remains the routing authority.

## Planned tickets — not GitHub issues yet

- [ ] Replace fixed budget-to-model bindings with project-defined model capability classes while preserving explicit model pinning as an option.
- [ ] Allow each workflow role to request a capability class instead of a concrete model.
- [ ] Define ordered approved fallback routes per capability class and role.
- [ ] Standardize model/harness invocation telemetry: provider, model, role, start/end, outcome, failure category, context/usage information when available and estimated/known cost.
- [ ] Add routing decisions for explicit provider/model unavailability, usage exhaustion, rate limits and context exhaustion.
- [ ] Add structured cross-session handoffs containing goal, current state, durable decisions, changed files/SHAs, verification evidence, prior attempts and the remaining problem instead of replaying raw conversations.
- [ ] Add hard configurable ceilings per issue, session/night and month for measurable cost/token/request/attempt dimensions; exceeding a hard boundary blocks or requires owner override.
- [ ] Show the selected route, allowed fallbacks and remaining budget in effective-policy/status output before write-capable work.
- [ ] Test fallback and budget enforcement with deterministic fake providers before depending on real provider failures.

### v0.0.3 release boundary

The project describes the **kind of worker** a role needs and the safe routes it may use. Models are replaceable resources; the orchestrator owns the policy.

---

# v0.0.4 — Multi-harness and provider portability

**Outcome:** the model-agnostic architecture becomes real rather than theoretical. A single workflow may use different approved coding harnesses/providers without changing workflow semantics.

## OpenCode feasibility conclusion

The current repository is **not deeply coupled to Codex**. `WorkflowRunner` already depends on the semantic `CodingHarness` contract, integration tests already replace the real harness with a fake, and workflow state/Git/verification/publication remain orchestrator-owned. Codex-specific coupling is concentrated in harness construction, CLI invocation, preflight defaults and concrete model bindings.

The recommended direction is therefore **add OpenCode alongside Codex**, not replace Codex and not build a second workflow engine. Keep `CodingHarness` as the durable orchestration boundary and let OpenCode own provider/model execution underneath its adapter.

The main migration risk is isolation rather than coding capability. OpenCode permissions can restrict tools/commands, but they must not automatically be treated as equivalent to Codex's `read-only` / `workspace-write` sandbox modes. Before OpenCode is trusted for unattended write-capable execution, validate that the permission boundary is sufficient or add an external sandbox/container/process boundary where required.

Rough effort from the current codebase:

- proof of concept: approximately 0.5–1 focused day;
- functional OpenCode adapter: approximately 2–3 focused days;
- production-quality support alongside Codex: approximately 3–6 focused engineering days;
- isolation hardening plus representative dogfooding: approximately 1–2 weeks.

## Planned OpenCode migration slice — GitHub issues still need to be created

> **Issue status:** none of the OpenCode migration tickets below have been created as GitHub issues yet. They remain planned backlog work. Refine them against the then-current repository and create bounded GitHub issues before implementation begins.

- [ ] Introduce explicit harness selection and a small harness factory so `runner.ts` and `cli.ts` no longer instantiate `CodexCliHarness` directly; preserve Codex behavior as the initial default.
- [ ] Add shared `CodingHarness` conformance/contract tests covering structured results, read-only stages, write-capable stages, malformed output, cancellation and ambiguous partial-write recovery.
- [ ] Add an OpenCode adapter behind the existing `CodingHarness` contract using the stable OpenCode SDK/API rather than creating OpenCode-specific workflow logic.
- [ ] Keep OpenCode sessions stage-scoped initially: fresh sessions for planning, implementation, remediation, independent/security review and special verification so hidden session state does not become workflow state or weaken review independence.
- [ ] Map the existing Zod stage schemas into OpenCode structured JSON-schema output while keeping Zod as the final authoritative runtime validator.
- [ ] Define stage-specific OpenCode permission profiles for read-only planning/review, worktree-write implementation/remediation and special verification; deny publication authority such as `git commit`/`git push` where the orchestrator owns those actions.
- [ ] Investigate and document the OpenCode isolation boundary versus Codex sandbox modes; add an external sandbox/container/process boundary if OpenCode permissions alone cannot satisfy the orchestrator's unattended-execution safety contract.
- [ ] Generalize final model binding so durable role/budget classes remain provider-independent while OpenCode can bind them to `provider/model` identifiers and provider-specific reasoning variants without leaking those concepts into workflow semantics.
- [ ] Wire OpenCode abort/session shutdown into `ExecutionScope` cancellation and prove that SIGINT/SIGTERM cannot release the workflow lock while OpenCode or its descendants may still be mutating the worktree.
- [ ] Normalize OpenCode lifecycle/error telemetry such as provider/model, permission denial, structured-output failure, provider failure and cancellation without persisting giant/raw agent transcripts into `RunState`.
- [ ] Update preflight/configuration so the selected harness determines required executable/SDK/authentication checks instead of hard-coding `codex --version`.
- [ ] Dogfood Codex and OpenCode on comparable real ROI Calculator issues, including at least one alternate OpenCode provider/model, and compare scope compliance, structured-output reliability, verification/review quality, interruption recovery, runtime and cost before changing the default harness.

## Additional multi-harness/provider tickets — not GitHub issues yet

- [ ] Support OpenRouter-backed models through an approved harness/provider boundary without moving workflow authority into OpenCode/OpenRouter.
- [ ] Add a Claude Code harness adapter behind the same semantic contract.
- [ ] Define harness capability/health discovery so routing knows whether a worker supports required permissions, structured output, context capacity and tools.
- [ ] Add provider/harness-specific prompt compilation so stable prompt best practices can differ without duplicating workflow logic.
- [ ] Promote the checked-in review skills into harness prompt compilation so orchestrated and interactive reviews share one contract. `.opencode/skills/` and `.agents/skills/` already carry `independent-review` and `adversarial-security-review` twins with a `ReviewResult`-compatible verdict/finding contract, but orchestrated `codex exec` runs in target worktrees cannot auto-discover dev-orchestrator repo skills, so `reviewPrompt()` still inlines equivalent instructions. Compile review prompts from the checked-in skills (keeping the twins in sync until one source feeds both) without duplicating workflow logic or leaking harness concepts into workflow semantics.
- [ ] Pilot prompt-compiled Trail of Bits review/scan skills (research: `docs/harness-engineering/06-third-party-skills-opencode-integration.md`). Compile trimmed `differential-review`, `post-patch-validation`, `fp-check`, and `vulnerability-triage-brocards` hygiene into the existing `reviewPrompt()`/`remediationPrompt()` `BLOCKER`/`DEFECT`/`FOLLOW_UP` contract without changing the `ReviewResult` schema; map interactive approval gates to owner-decision gates, never silent auto-approval.
- [ ] Pilot deterministic Trail of Bits scanner evidence (semgrep + supply-chain). Run the `static-analysis`/semgrep scan and `supply-chain-risk-auditor` checks as bounded orchestrator-owned verification commands (existing timeout/output caps, mandatory `semgrep --metrics=off`), cited as exact-SHA evidence by reviewers rather than model narrative; add harness-dependent preflight for scanner binaries only when these checks are enabled.
- [ ] Adopt only the `code-improver` scope-guard/findings-ledger checklist into bounded remediation. Do not grant third-party skills an autonomous fix loop: `FOLLOW_UP` findings never authorize implementation and only `BLOCKER`/`DEFECT` authorize remediation within existing retry budgets and SHA-invalidation rules.
- [ ] Allow configurable cross-family implementation/review separation, for example one model family implements while another independently reviews.
- [ ] Add local/OpenAI-compatible endpoint support through the same routing layer when the configured hardware/harness can actually execute the requested class.
- [ ] Verify that a workflow can switch harness/model after an approved fallback event using only structured durable handoff state.
- [ ] Dogfood at least two distinct harness/provider routes on real issues before release.

### v0.0.4 release boundary

Codex is no longer a product dependency. Workflow state, quality gates and owner authority survive changes in harness/provider/model.

---

# v0.0.5 — Closed-loop pull-request maintenance

**Outcome:** a PR is no longer the end of autonomous execution. The orchestrator can safely respond to later CI failures and review feedback while preserving scope and owner authority.

## Planned tickets — not GitHub issues yet

- [ ] Watch required CI checks after PR creation and reconnect a run when a relevant check later fails.
- [ ] Classify PR review comments as in-scope defect, clarification required, approved change, or follow-up/new work.
- [ ] Automatically remediate clearly in-scope CI/review defects within configured retry and authority limits, then re-run all invalidated verification/review gates.
- [ ] Ask the owner a focused clarifying question when review feedback materially changes intent or scope.
- [ ] Turn genuine follow-up discoveries into a full implementation-ready proposed issue with acceptance criteria, dependencies, risk and verification requirements.
- [ ] Require explicit owner approval before creating a proposed follow-up issue or inserting it into the backlog.
- [ ] Keep PR/evidence state synchronized across later commits and refuse to reuse stale review evidence.
- [ ] Produce a compact PR handoff showing what changed after initial publication and why.

### v0.0.5 release boundary

The orchestrator owns the engineering loop until the PR is genuinely stable, rather than declaring success the moment a branch is published.

---

# v0.0.6 — Graduated authority and low-risk auto-merge

**Outcome:** autonomy becomes an explicit ladder. Repositories can grant more authority over time without turning all safety controls on or off at once.

## Planned tickets — not GitHub issues yet

- [ ] Define repository authority levels such as `observe`, `implement`, `publish-pr` and `auto-merge-low-risk`.
- [ ] Make authority level an upper bound: the orchestrator may always choose to do less when evidence/confidence is insufficient.
- [ ] Add explicit auto-merge allowlists by risk/category with hard deny rules for areas such as auth, billing, security, destructive data and infrastructure unless deliberately overridden.
- [ ] Require configured deterministic checks and required independent reviews to pass on the exact merge candidate before auto-merge is even eligible.
- [ ] Add conditional/required Playwright or equivalent browser acceptance as an auto-merge gate for UI work according to repository policy.
- [ ] Rebase/update against current `main` and rerun invalidated checks immediately before auto-merge.
- [ ] Add a human-readable `why merge is/is not allowed` policy explanation.
- [ ] Add owner emergency stop / disable-auto-merge control that is enforced immediately.
- [ ] Dogfood auto-merge only on deliberately low-risk work and retain manual merge as the default for new repositories.

### v0.0.6 release boundary

Low-risk routine changes can merge without owner action only when explicit authority **and** objective evidence agree. Uncertainty remains a veto.

---

# v0.0.7 — Safe multi-issue execution

**Outcome:** one repository can process more than one independent issue without allowing concurrency to create hidden textual or semantic conflicts.

## Planned tickets — not GitHub issues yet

- [ ] Build an executable dependency graph from backlog order and explicit hard dependencies.
- [ ] Add a planning-time affected-area/resource claim for candidate issues.
- [ ] Introduce conservative repository/resource locks for known shared foundations such as schema, auth, central config and dependency manifests.
- [ ] Allow configurable concurrent worktrees only for issues classified as sufficiently independent.
- [ ] Detect direct file overlap and likely architecture/data dependency overlap before concurrent execution begins.
- [ ] Add a merge queue that rebases each candidate onto the newest accepted base and reruns invalidated verification/review before merge/publication.
- [ ] Serialize ambiguous/conflicting work automatically instead of forcing concurrency.
- [ ] Add per-repository maximum concurrency and resource/budget limits.
- [ ] Prove that concurrent work either merges safely or is conservatively serialized through integration and dogfood scenarios.

### v0.0.7 release boundary

Parallelism is an optimization applied only when independence can be demonstrated. Shared foundations remain serialized.

---

# v0.0.8 — Multi-repository portfolio operation

**Outcome:** one orchestrator can operate a portfolio of repositories while preserving repository-specific policy, state, budgets and model/harness choices.

## Planned tickets — not GitHub issues yet

- [ ] Add a repository registry with per-repo source paths, policy, authority, routing and validation configuration.
- [ ] Isolate state/evidence/worktrees so a failure or corrupted run in one repository cannot contaminate another.
- [ ] Add a portfolio queue that can select eligible work across repositories without overriding each repo's canonical backlog/priority contract.
- [ ] Support per-repository and global concurrency/resource ceilings.
- [ ] Add per-repository budget enforcement plus a portfolio-wide nightly/monthly ceiling.
- [ ] Add scheduling/fairness rules so one noisy repository cannot starve all others.
- [ ] Produce a portfolio summary of completed PRs, blocked work, spend, required decisions and worker health.
- [ ] Add bulk pause/resume/emergency-stop controls that preserve repository-specific state.
- [ ] Dogfood across at least two real product repositories before release.

### v0.0.8 release boundary

A single local control plane can manage multiple products without turning them into one shared failure domain.

---

# v0.0.9 — External control surfaces and project-system adapters

**Outcome:** the CLI remains canonical, but the owner can receive notifications/decisions and source tickets from other tools without moving workflow authority into those tools.

## Planned tickets — not GitHub issues yet

- [ ] Define a small notification/owner-decision adapter contract independent of GitHub comments.
- [ ] Add one phone-friendly messaging integration first, selected between Telegram, Slack or Discord based on actual owner use.
- [ ] Add remaining messaging adapters only if useful after the first integration proves the contract.
- [ ] Support approve/answer/stop actions from messaging surfaces with authenticated correlation to the exact pending decision/run.
- [ ] Define a project-system work-item adapter contract separate from execution policy.
- [ ] Add a Linear adapter for reading/updating approved work when demanded by real usage.
- [ ] Add a Notion adapter only if a concrete Notion workflow exists; do not implement generic database automation speculatively.
- [ ] Keep GitHub issue/backlog support first-class rather than forcing all projects through an abstraction layer.
- [ ] Add thin native command/integration shells for Codex, Claude Code and OpenCode that invoke the standalone core instead of duplicating workflow logic.

### v0.0.9 release boundary

The product is CLI-first and integration-rich, not dashboard-first. External systems are control/work sources; the Dev Orchestrator core remains authoritative.

---

# v0.1.0 — Local-first public beta

**Outcome:** the personal tool becomes installable and understandable by another technical user without Jurre-specific repository knowledge, while remaining useful entirely locally.

## Planned tickets — not GitHub issues yet

- [ ] Decide and record the externalization/open-source boundary before publishing anything.
- [ ] Add a supported installation/release path with pinned runtime/package requirements.
- [ ] Add `init`/configuration onboarding that generates a minimal repo-authoritative configuration without hiding important safety choices.
- [ ] Validate configuration with actionable errors and versioned config migrations.
- [ ] Provide a small fixture/example repository that demonstrates refinement, execution, owner gates, recovery and PR publication.
- [ ] Add compatibility tests for supported operating systems, Git versions and primary harness versions.
- [ ] Document the authority model, security boundaries, data sent to remote models and recovery semantics for external users.
- [ ] Create a stable extension contract only for adapters already proven by at least two implementations; avoid speculative plugin APIs.
- [ ] Run a fresh security/reliability review before public beta.
- [ ] Validate installation and first successful PR with several external technical users before calling the beta usable.

### v0.1.0 release boundary

A new technical user can install the local tool, connect a repository/harness and produce a trustworthy PR without private setup knowledge.

---

# v0.2.0 — Optional managed persistence and remote coordination

**Outcome:** users who want always-on behavior can use a managed control-plane backend while execution workers and repository code can remain on their own machines/infrastructure.

## Planned tickets — not GitHub issues yet

- [ ] Define the local-versus-managed trust/data boundary and what information never needs to leave the user's worker.
- [ ] Add a state-store abstraction proven first with local state and one managed durable backend.
- [ ] Add authenticated device/worker enrollment and secure reconnect after worker restarts.
- [ ] Persist run metadata, decisions, evidence references and queue state durably in managed mode.
- [ ] Add managed notification delivery and pending-decision synchronization without requiring a custom web dashboard.
- [ ] Add worker heartbeats and clear offline/degraded state.
- [ ] Add encrypted backup/recovery for managed control-plane state.
- [ ] Keep local-only mode fully functional and avoid making the managed service a runtime dependency for the open/local core.
- [ ] Define the paid managed-persistence boundary only after actual external usage supports it.

### v0.2.0 release boundary

The same CLI/integration workflow can use either local persistence or an optional managed coordination backend without changing repository workflow semantics.

---

# v0.3.0 — Team operation and centralized governance

**Outcome:** small teams can share the orchestrator safely with explicit roles, approvals, policy and budgets instead of sharing one founder credential/context.

## Planned tickets — not GitHub issues yet

- [ ] Add organization/team/project membership around the managed control plane.
- [ ] Define RBAC for administration, roadmap approval, engineering decisions, merge authority, worker operation and read-only audit access.
- [ ] Support multiple authorized owner/decision roles without accepting ambiguous unauthenticated chat commands.
- [ ] Add centralized organization policy that can set stricter ceilings while allowing repository-specific configuration underneath it.
- [ ] Add centralized model/provider budget policy and spend limits by team/repository/role.
- [ ] Add team-visible pending decisions, blocked work and PR-ready notifications through existing integration surfaces.
- [ ] Add immutable audit records for authority/policy changes and consequential approvals.
- [ ] Add secret/provider configuration references that can be scoped to appropriate workers without exposing all credentials to all users.
- [ ] Add SSO/enterprise identity only when a real customer requirement justifies it rather than as a default beta feature.

### v0.3.0 release boundary

Teams can delegate engineering execution without losing clear ownership of product decisions, authority or spend.

---

# v0.4.0 — Distributed worker fabric

**Outcome:** execution can occur on multiple registered machines—including an always-on Mac Studio/local inference box—while the control plane safely schedules work to workers with the right capabilities.

## Planned tickets — not GitHub issues yet

- [ ] Define worker registration, identity, heartbeat and capability advertisement.
- [ ] Add leased job execution so two workers cannot own the same write-capable stage concurrently.
- [ ] Route work based on repository access, harness availability, model/provider capability, hardware and policy requirements.
- [ ] Support dedicated local-model workers alongside cloud-backed coding workers.
- [ ] Add worker drain/offline/recovery behavior that preserves durable workflow state.
- [ ] Scope credentials/secrets so workers receive only the minimum material required for their assigned stage.
- [ ] Add optional container/VM execution isolation for workers where stronger host protection is required.
- [ ] Prevent one compromised/failing worker from gaining authority to alter workflow policy or another repository's work.
- [ ] Add cross-worker structured handoff and exact-SHA evidence transfer.
- [ ] Validate overnight operation across at least two physically separate workers before release.

### v0.4.0 release boundary

Workers are replaceable execution capacity. Workflow authority and durable state remain independent of any particular machine.

---

# v0.5.0 — Repository-specific model intelligence and evaluation

**Outcome:** model selection can use evidence from the actual repository/workflow instead of generic model benchmarks, while explicit user routing remains available.

## Planned tickets — not GitHub issues yet

- [ ] Record repo-specific role outcomes such as first-pass verification, review defect rate, remediation cycles, cost, context use and execution time.
- [ ] Define an optional structured decision/outcome telemetry export for research use (for example bounded decision context, prediction, later observed outcome and label provenance) without treating model output as ground truth; keep it opt-in, privacy-aware and separate from operational logs/raw prompts.
- [ ] Build a sanitized historical task/evidence corpus from completed runs without depending on raw private chain-of-thought transcripts.
- [ ] Add `eval` tooling that replays representative bounded repository tasks against candidate model/harness routes.
- [ ] Define pass thresholds per workflow role/capability class rather than one global model score.
- [ ] Add repository-specific model eligibility based on measured quality thresholds.
- [ ] Add optional cheapest-passing routing within an owner-approved capability/fallback set.
- [ ] Preserve explicit model pinning and deterministic routing for users who do not want adaptive selection.
- [ ] Track model/provider regressions over time and automatically make a route ineligible when it falls below a configured quality floor.
- [ ] Evaluate local models against the same repository-specific thresholds before granting them higher-risk roles.
- [ ] Evaluate a bounded local cybersecurity-specialist worker class: compare a strong general/coding model with one or two specialist models such as RedSage/Dolphin Cyber on seeded repository vulnerabilities and isolated security-lab targets; pair models with deterministic tools (for example Semgrep, CodeQL, Trivy/OSV, ZAP and Nuclei where appropriate); measure detection/reproduction rate, false positives, patch correctness, regression-test quality, runtime and cost; and only grant `security-review` or isolated `security-lab` roles when a local route clears the configured threshold without weakening sandbox or authority boundaries.

### v0.5.0 release boundary

The question becomes `does this model reliably clear this repo's role threshold?`, not `is this model generally good at coding?`.

---

# v0.6.0 — Audit, evidence and operational observability

**Outcome:** every consequential completion/block/routing decision can be explained from durable structured evidence without reading giant model transcripts.

## Planned tickets — not GitHub issues yet

- [ ] Replace/augment snapshot-only run state with an append-only structured run event history while retaining efficient current-state reads.
- [ ] Add run replay showing stage transitions, checkpoints, decisions, routing changes, verification and remediation chronology.
- [ ] Generate a compact evidence bundle for a completed PR: issue policy, exact SHAs, checks, special verification, review findings and owner decisions.
- [ ] Add cost/token/request/time reporting by repository, issue, role, model/provider and worker where data is available.
- [ ] Add failure/stall/rate-limit/provider-health operational metrics suitable for local or managed monitoring.
- [ ] Add configurable retention/redaction for raw prompts, structured handoffs, logs and evidence.
- [ ] Make route/stop/auto-merge decisions explainable from the policy and evidence that caused them.
- [ ] Provide a useful blocked-run diagnosis without revealing hidden model reasoning or requiring raw transcript inspection.

### v0.6.0 release boundary

A user can answer `what happened, why, what code was verified, what did it cost, and why did the orchestrator stop/merge?` from durable evidence.

---

# v0.7.0 — Stable extensibility contracts

**Outcome:** the system can accept new harnesses, providers, project systems, notification surfaces and state backends without turning the core into a generic framework or duplicating workflow logic.

## Planned tickets — not GitHub issues yet

- [ ] Stabilize the harness adapter contract based on the real Codex/OpenCode/Claude implementations.
- [ ] Stabilize the project-system adapter contract based on GitHub plus at least one proven secondary system.
- [ ] Stabilize notification/decision adapter contracts based on actual messaging integrations.
- [ ] Stabilize local/managed state-store contracts after both are operating in production use.
- [ ] Add adapter conformance tests covering permissions, structured output, cancellation, recovery and error classification.
- [ ] Version adapter contracts and define compatibility/migration rules.
- [ ] Document how third-party adapters can extend execution surfaces without being allowed to change core authority/workflow semantics.
- [ ] Keep workflow policy intentionally non-pluggable where extensibility would weaken safety invariants.

### v0.7.0 release boundary

Extensibility exists at proven seams. The core workflow remains small, opinionated and authoritative.

---

# v0.8.0 — Security and isolation hardening

**Outcome:** the local/managed/distributed product has explicit defenses against malicious repository content, over-privileged workers, secret leakage and authority escalation.

## Planned tickets — not GitHub issues yet

- [ ] Produce and maintain a formal threat model for repository input, model/harness execution, GitHub/project-system actions, managed state and worker communication.
- [ ] Harden prompt/context assembly against repository instructions attempting to override orchestrator authority or exfiltrate secrets.
- [ ] Enforce least-privilege credentials per adapter, repository, stage and worker.
- [ ] Add secret redaction/detection before prompts, logs, evidence and public-history publication.
- [ ] Harden worktree/path/process boundaries against writes outside the authorized workspace.
- [ ] Add optional stronger sandbox/container/VM profiles for untrusted repositories or higher-risk autonomous work.
- [ ] Sign/authenticate remote worker/control-plane communication and reject replayed/stale authority messages.
- [ ] Add dependency/supply-chain and release-integrity checks appropriate for distributing the orchestrator itself.
- [ ] Perform adversarial security review of authority expansion, auto-merge, remote workers and managed control-plane boundaries.
- [ ] Resolve all release-blocking security findings before v0.9.0.

### v0.8.0 release boundary

No worker, harness, repository instruction or external integration can silently grant itself more authority than the configured owner policy permits.

---

# v0.9.0 — v1 release candidate hardening

**Outcome:** freeze feature expansion and prove that the complete product vision is dependable, upgradeable and supportable before declaring v1 stable.

## Planned tickets — not GitHub issues yet

- [ ] Freeze the v1 feature/compatibility matrix and explicitly move non-essential ideas beyond v1.
- [ ] Add end-to-end failure-injection tests for provider outages, worker loss, network partitions, process crashes and partial external actions.
- [ ] Test configuration/state migrations from supported earlier versions without losing run/evidence data.
- [ ] Run sustained dogfood across multiple repositories, multiple workers, different harnesses/providers and low-risk auto-merge workflows.
- [ ] Validate local-only, local-with-remote-models and managed/team operating modes independently.
- [ ] Run cross-platform installation/upgrade/recovery tests for supported environments.
- [ ] Perform final performance/resource tuning without weakening correctness or observability.
- [ ] Complete operator documentation for install, configuration, policy, routing, recovery, security, workers, integrations and upgrades.
- [ ] Run an independent reliability/security review and resolve release blockers.
- [ ] Hold a release-candidate period where only defects, documentation gaps and proven operational pain are addressed.

### v0.9.0 release boundary

No known critical correctness, authority, recovery or data-integrity defect remains, and the system has sustained real-world dogfood rather than only synthetic test success.

---

# v1.0.0 — Complete initial product vision

**Outcome:** Dev Orchestrator is a stable model-agnostic engineering control plane that can turn approved work into verified outcomes across repositories, harnesses, providers and workers while keeping consequential authority with humans.

v1.0.0 is primarily a **release/contract milestone**, not an excuse for another feature batch.

## Planned release gates — not GitHub issues yet

- [ ] The local CLI remains a first-class complete product; no hosted service is required to use the core workflow.
- [ ] Approved rough work can be refined into implementation-ready tickets without silent roadmap mutation.
- [ ] An owner-approved product/design brief or milestone can be decomposed into proposed bounded implementation slices when useful, but issue creation, sequencing and backlog mutation remain subject to explicit owner approval.
- [ ] Single-issue, sequential backlog and safely concurrent execution are all supported within explicit policy limits.
- [ ] Models/providers/harnesses are replaceable through project-defined capability classes, fallbacks, health/context handling and hard budgets.
- [ ] Cloud and validated local workers can participate under the same workflow/evidence contract.
- [ ] Tests, issue-specific verification and independent review provide evidence on exact code SHAs; model self-confidence never substitutes for verification.
- [ ] PR CI and review feedback can re-enter the governed workflow; follow-up work is proposed but requires owner approval before backlog mutation.
- [ ] Authority can graduate from observe → implement → PR → explicitly allowed low-risk auto-merge while uncertainty can always veto autonomous action.
- [ ] Multiple repositories and workers are isolated, recoverable and governed by per-repo plus optional organization policy.
- [ ] CLI plus approved integrations (GitHub/project systems/messaging/native harness shells) provide control without requiring a custom dashboard.
- [ ] Local-only operation and optional managed persistence/team coordination coexist without making managed infrastructure a dependency of the local core.
- [ ] Repository-specific evals can inform model eligibility/economics while explicit deterministic routing remains supported.
- [ ] Durable audit/evidence can explain completion, blocking, routing, spend and authority decisions without depending on raw model conversations.
- [ ] Self-modification, authority expansion, destructive production actions and other consequential boundaries still require explicit human authorization.
- [ ] Upgrade, recovery, security and compatibility contracts are documented and validated through sustained dogfooding.

## v1.0.0 operating model

```text
customer / product / support signals
            ↓
  human defines product/design intent
            ↓
      human prioritizes
            ↓
 rough approved work / milestone
            ↓
 refine / propose bounded implementation slices
            ↓
 owner approves scope/backlog
            ↓
   Dev Orchestrator control plane
      ├─ policy / risk / authority
      ├─ model + harness routing
      ├─ budgets + session health
      ├─ durable state / recovery
      ├─ workers / concurrency
      ├─ deterministic + Playwright/special verification
      ├─ independent/security/UX-aware review
      ├─ CI + review follow-up
      └─ evidence / audit
            ↓
 replaceable execution workers
 Codex / Claude Code / OpenCode / APIs / local models
            ↓
 verified PRs / permitted low-risk merges / useful blockers
            ↓
 human focuses on product, customers and consequential decisions
```

North-star remains:

> **Turn approved product intent and an engineering backlog into verified, secure and maintainable software through a model-agnostic engineering control plane, so the human can focus on product and design rather than babysitting coding agents.**

---

# Explicitly beyond v1 unless product evidence changes the boundary

The current v1 vision does **not** require:

- an IDE replacement;
- a mandatory web dashboard;
- autonomous product-roadmap creation without owner approval;
- models silently creating/prioritizing their own work;
- unrestricted production mutation/deployment;
- one proprietary model/provider/harness as a hard dependency;
- a universal generic agent framework;
- replacing GitHub/Linear/Notion as systems of record;
- maximizing autonomous throughput at the expense of correctness.

Deployment/staging automation may become a later governed extension, but the current product is complete at the engineering-control/merge boundary unless real usage proves that boundary insufficient.

---

# Promoting a planned ticket into executable work

Use this decision path:

```text
planned ticket approaches current release
        ↓
still solves a demonstrated problem?
   no → remove/defer it
   yes
        ↓
inspect current repository + dogfood evidence
        ↓
refine scope / acceptance criteria / dependencies / risk
        ↓
does it change durable product or architecture policy?
   yes → update PRODUCT.md / ARCHITECTURE.md first
        ↓
owner approves executable work?
   no → keep planned/deferred
   yes
        ↓
create one bounded GitHub issue
        ↓
replace planned row/reference with real issue number
        ↓
update only directly affected dependencies
```

Do not pre-create the entire roadmap as GitHub issues. The repository at v0.0.8 will not be the repository we can accurately specify today.
