# AGENTS.md — Dev Orchestrator

This repository builds a small, reliable development workflow controller. Keep the implementation boring, explicit and replaceable.

## Principles

- The orchestrator owns workflow state and completion decisions.
- Coding harnesses are adapters, not the control plane.
- Deterministic checks beat model assertions.
- Human input is an exception path for material decisions, not a mandatory approval step.
- Reviewers may find defects; they may not expand product scope.
- V1 stops at a merge-ready PR. Do not add automatic merge/deploy behavior without an explicit later decision.
- Do not leak credentials into prompts, logs, commits, PR descriptions or issue comments.
- Public project history must describe work/results, never the internal model, agent, Codex/OpenCode, or automation mechanism.

## Scope discipline

Do not add dashboards, distributed workers, queues, Postgres, model routing, OpenCode, local inference or multi-repo scheduling to V1 unless a specific issue requires it.

## Validation

Run relevant TypeScript checks/tests before claiming completion. Add focused tests for parsers, state transitions and structured-output validation.
