# Changelog

This file records meaningful completed Dev Orchestrator work after it reaches `main`.

Keep entries concise and outcome-focused. Do not turn this into a second backlog or an agent transcript.

## Unreleased

- Hardened finalization and resume so verification, repository-record updates, exact finalization commits, non-force pushes and PR publication are crash-safe and idempotent.
- Added repository workflow defaults and effective policy compilation with issue overrides, conservative inference, per-field provenance, validation visibility, CLI inspection, and monotonic resume behavior.
- Added interactive issue refinement with read-only repository inspection, structured implementation-ready issue proposals, evidence/questions/split recommendations, explicit approval, stale-body protection and workflow-policy weakening guards.
- Added explicit GitHub issue execution with `run <issue>`, while preserving backlog mode via `run --backlog` and the no-target alias.
- Reset the repository contract around the v0.0.1 product, architecture and execution backlog.
- Established the reproducible v0.0.1 repository baseline with pnpm 10.15.1 pinned in package metadata, CI and setup guidance, plus linting and CI validation.
- Added a deterministic end-to-end workflow test harness covering successful execution, owner decisions, review remediation, SHA boundaries and preflight blocking without network or model credentials.
- Added operator-friendly run status with human-readable and JSON output, recovery summaries, actionable blocked handoffs, and conservative repeated-resume handling for ambiguous partial writes.
