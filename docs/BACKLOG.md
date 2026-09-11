# Implementation Backlog

This file is the **canonical execution sequence for open implementation work** in Dev Orchestrator.

GitHub issue numbers are immutable identifiers only. They do not encode priority. Work top-to-bottom unless an issue's dependencies clearly allow safe independent work.

## How to use this file

- The GitHub issue owns scope, acceptance criteria, risk and hard dependencies.
- This file owns intended sequencing and current focus.
- Do not duplicate issue bodies here.
- Insert newly approved work where it belongs; do not renumber or rewrite unrelated issues.
- Durable product/architecture changes belong in `PRODUCT.md` / `ARCHITECTURE.md` before or alongside implementation work.
- Do not create implementation issues for future hypotheses until evidence makes them current work.

## Current focus

Start with:

1. #1 — Establish the deterministic v0.0.1 repository baseline
2. #2 — Add an end-to-end workflow test harness

The existing prototype code is useful reference/starting implementation, but v0.0.1 is not considered proven until the backlog below and release-validation gate are complete.

## v0.0.1 execution sequence

### Foundation

- [ ] #1 — Establish the deterministic v0.0.1 repository baseline
- [ ] #2 — Add an end-to-end workflow test harness

### Workflow contract

- [ ] #8 — Define repository-level workflow defaults and effective policy output

### Operator workflow

- [ ] #3 — Support running an explicitly selected GitHub issue
- [ ] #4 — Add interactive issue refinement before implementation

### Reliability

- [ ] #5 — Make run status and recovery operator-friendly
- [ ] #6 — Harden crash-safe finalization and resume behavior

### Release validation

- [ ] #7 — Dogfood the complete v0.0.1 workflow against ROI Calculator

## v0.0.1 release boundary

The milestone is complete when a normal owner workflow looks like:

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

## Deliberately not scheduled for v0.0.1

These are documented product hypotheses, not current commitments:

- OpenCode / Claude Code harnesses
- OpenRouter/direct provider APIs
- model capability classes/fallback chains
- provider quota/health/context routing
- hard euro/token budgets and cost optimization
- repo-specific model performance learning/evals
- local inference
- daemon/always-on service
- Slack/Discord/Telegram integration
- Linear/Notion/Jira adapters
- CI/review-comment autonomous follow-up
- parallel issue execution
- multi-repository scheduling
- authority levels / low-risk auto-merge
- deployment/production automation
- hosted persistence/team features

Promote one of these only after v0.0.1 usage demonstrates a real constraint or repeated manual burden.

## Adding backlog work

Use this decision path:

```text
new requirement discovered
        ↓
already covered by an open issue?
   yes → update only if actual scope changed
   no
        ↓
does it change durable product/architecture policy?
   yes → update source-of-truth doc first
        ↓
owner approves new work?
   no → preserve as follow-up/research only
   yes
        ↓
create one bounded GitHub issue
        ↓
insert one row in the correct backlog position
        ↓
update only directly affected dependencies
```

The orchestrator may propose this work. It must not silently add or reprioritize it.
