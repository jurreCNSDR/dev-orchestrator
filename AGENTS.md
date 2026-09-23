# AGENTS.md — Dev Orchestrator

This repository builds a small, conservative development control plane that turns approved GitHub work into verified pull requests.

Read before substantial work:

- `docs/PRODUCT.md` — product scope and v0.0.1 outcome
- `docs/ARCHITECTURE.md` — workflow/state/trust boundaries
- `docs/BACKLOG.md` — canonical execution sequence

Do not reconstruct product intent from old commits or chats when current repository docs answer the question.

## 1. Responsibility boundary

The owner decides:

- roadmap/priorities;
- product scope and desired user behavior;
- UX/design direction and material design trade-offs;
- material architecture/security/data/billing/infrastructure choices;
- authority expansion;
- self-modification policy;
- merge for v0.0.1.

Dev Orchestrator code owns:

- workflow state;
- preflight;
- effective policy;
- routine engineering planning/decomposition inside approved scope;
- owner gates;
- verification/review routing;
- bounded remediation;
- recovery;
- branch/PR publication.

Coding harnesses are workers, not the control plane.

## 2. v0.0.1 scope discipline

The target is one reliable vertical loop:

```text
issue/refinement
→ preflight
→ plan
→ owner gate only when material
→ implementation
→ deterministic verification
→ independent review when required
→ bounded remediation
→ final verification
→ merge-ready PR
```

Do not add these unless a GitHub issue explicitly requires them:

- dashboard/web UI;
- daemon/service infrastructure;
- Postgres/Redis;
- multiple concurrent runs;
- OpenCode/Claude Code integration;
- OpenRouter/direct model APIs;
- automatic provider/model learning;
- parallel issue execution;
- auto-merge;
- deployment;
- messaging integrations;
- hosted/team features.

Preserve seams where cheap, but do not implement hypothetical abstractions.

The documented long-term product/design and unattended-operation vision does not expand v0.0.1 implementation scope. Prove the current loop through ROI Calculator dogfooding before promoting later roadmap items.

## 3. Inspect before editing

Before changing code:

1. read the issue;
2. read relevant current docs;
3. inspect existing implementation/tests;
4. identify the smallest change satisfying acceptance criteria;
5. surface material assumptions/decisions before making them.

Prefer repository evidence over generic agent-framework conventions.

Do not silently make product or architecture decisions.

## 4. Keep changes surgical

- Implement only the requested issue.
- Do not refactor unrelated code.
- Do not upgrade unrelated dependencies.
- Do not add speculative extensibility.
- Reuse existing simple patterns when they are adequate.
- Remove only artifacts made obsolete by the current change.
- Report adjacent work separately.

If the issue is unexpectedly broad, stop and propose decomposition rather than expanding the diff.

## 5. Architectural invariants

Preserve this separation:

```text
target repo / issue
      ↓
workflow control plane
      ↓
harness interface
      ↓
provider/model
```

Rules:

- Workflow state transitions belong to the orchestrator.
- `runner.ts` should coordinate workflow phases; complex operations may be extracted only when real dogfooding demonstrates a useful boundary with its own invariants, evidence, recovery behavior or multiple implementations. Avoid one-file-per-step refactors.
- A model/harness cannot declare itself merge-ready.
- Provider-specific concepts must not leak into durable workflow semantics without a current requirement.
- Planning/review are read-only.
- Implementation/remediation write only inside the issue worktree.
- Verification/review evidence applies only to the exact SHA it evaluated.
- Code changes after review invalidate applicable evidence.
- Reviewers may find scope; they may not create scope.
- `FOLLOW_UP` never authorizes current-issue implementation.
- Owner/backlog changes require explicit owner authority.
- Self-modification/authority expansion requires explicit owner approval.

## 6. Conservative recovery

Do not guess through ambiguous state.

If a write-capable process stops with uncertain uncommitted changes and no trustworthy completion evidence, block and provide a useful handoff.

Finalization/push/PR creation should be designed to retry safely and idempotently.

A clean `BLOCKED` state is preferable to confident corruption.

## 7. Git and publication

- Use isolated issue branches/worktrees.
- Keep commits coherent.
- Do not force-push/rewrite unrelated history.
- V0.0.1 stops at a merge-ready PR.
- Never merge to `main` or deploy automatically.
- Public target-repository history describes the work/evidence, not the internal model/harness/automation mechanism.

## 8. Security

- Never commit or print secrets.
- Keep credentials out of prompts where practical.
- Do not use production credentials or mutate production in v0.0.1.
- Do not weaken verification/security boundaries for convenience.
- Treat GitHub owner decisions as privileged input and authenticate them accordingly.

## 9. Validation

Every meaningful change must run the relevant repository checks.

Target baseline:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

If a command does not exist yet, implement the issue that establishes it rather than pretending it passed.

When a later issue introduces frontend/browser verification, prefer deterministic Playwright user-flow evidence (with useful screenshots/traces on failure) over an AI-only claim that the UI works. Browser evidence must follow the same exact-SHA invalidation rules as other special verification.

Add focused tests for changed behavior, especially:

- policy parsing/inheritance;
- workflow state transitions;
- issue selection/refinement;
- recovery/resume;
- Git/SHA evidence boundaries;
- review/remediation;
- finalization idempotency;
- structured harness output.

The v0.0.1 workflow needs integration tests with fake GitHub/harness dependencies so orchestration can be exercised without model/API spend.

## 10. Definition of done

An issue is done only when:

- requested scope is implemented;
- acceptance criteria are satisfied;
- no unrelated scope was added;
- relevant tests/checks pass;
- failure/recovery behavior is considered where relevant;
- durable docs are updated when a durable contract changed;
- required review findings are resolved or explicitly accepted by the owner;
- remaining follow-up is reported separately.

At completion report concisely:

```text
Summary
- what changed

Validation
- exact checks/tests and results

Risks / follow-up
- unresolved or out-of-scope discoveries
```
