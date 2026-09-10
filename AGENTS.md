# AGENTS.md — Dev Orchestrator

This repository builds a small, reliable development workflow controller. Keep the implementation boring, explicit and replaceable.

## Principles

- The target issue's `Workflow requirements` section is the primary execution-routing contract.
- The orchestrator owns workflow state, retry budgets, evidence and completion decisions.
- Coding harnesses are adapters, not the control plane.
- Model selection is policy: workflow role + issue risk → budget class → harness binding. A model does not choose its own budget/provider.
- Deterministic checks beat model assertions.
- Verification/review evidence is reusable only for the exact commit SHA it evaluated.
- Human input is an exception path for material decisions, scope changes and explicit production boundaries, not a mandatory plan approval step.
- Only repository-owner `/decision ...` comments authorize owner decisions.
- Durable owner decisions belong in repository source-of-truth docs; issue comments alone are not durable project memory.
- Reviewers may find defects; they may not expand product scope. Only `BLOCKER` and `DEFECT` findings authorize remediation in the current issue.
- V1 stops at a merge-ready PR. Do not add automatic merge/deploy behavior without an explicit later decision.
- Do not leak credentials into prompts, logs, commits, PR descriptions or issue comments.
- Public project history must describe work/results, never the internal model, agent, Codex/OpenCode, or automation mechanism.

## Architecture discipline

Read `docs/WORKFLOW.md`, `docs/ARCHITECTURE.md` and `docs/MODEL_BUDGETS.md` before changing workflow routing, state/evidence contracts or model policy.

Preserve these separations:

```text
repository/issue contract
        ↓
workflow control plane
        ↓
role + risk budget policy
        ↓
harness adapter
        ↓
provider/model
```

Do not bake provider-specific concepts into workflow states or issue metadata.

## Scope discipline

The current V1 includes role/risk model-budget routing because it is required to create a clean future OpenCode boundary.

Do not add a custom dashboard, distributed workers, queues, Postgres, OpenCode runtime integration, local inference or multi-repo scheduling unless a specific issue requires it.

OpenCode should eventually be added as another `CodingHarness`, not as a replacement workflow engine.

## Safety boundaries

- Planning and review should remain read-only.
- Write-capable implementation/remediation sessions may modify the issue worktree only.
- Special verification may create ignored test/cache artifacts but must leave tracked/unignored implementation state unchanged.
- Never autonomously cross production credential, production mutation, deployment or merge-to-main boundaries.
- Never guess through an interrupted write stage with ambiguous uncommitted changes.

## Validation

Run relevant TypeScript checks/tests before claiming completion. Add focused tests for parsers, routing policy, state/resume behavior, finalization idempotency and structured-output validation.
