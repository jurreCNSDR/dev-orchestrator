# Dev Orchestrator

A small, issue-driven development workflow runner for solo-founder repositories.

The first implementation deliberately uses **Codex as the coding harness** and GitHub as the mobile control surface. The orchestrator owns workflow state, human decision gates, independent review, deterministic verification, and publication boundaries. The coding harness does not decide when work is complete or publish directly to `main`.

## V1 goal

Take the next executable issue from a repository backlog through:

```text
select → plan → owner gate when required → implement → verify
      → fresh independent review → remediate/re-review → final verify
      → update project records → push branch → create merge-ready PR
```

The owner should only be interrupted for a real product/architecture/security/data/billing/infrastructure decision or when the workflow is blocked after bounded remediation attempts.

## Status

Initial implementation is being bootstrapped. See `docs/ARCHITECTURE.md` and `docs/WORKFLOW.md` for the intended V1 contract.
