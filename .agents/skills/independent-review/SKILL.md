---
name: independent-review
description: Use when reviewing an implementation diff for correctness, contract compliance and scope hygiene. Triggers on independent review, fresh review, REVIEWING, verify diff against issue, BLOCKER DEFECT FOLLOW_UP verdict.
---

<!-- Maintainer note (not a review instruction): canonical twin is
.opencode/skills/independent-review/SKILL.md — keep both in sync. -->

# Independent Review

Perform a fresh independent implementation review of an exact code diff. Assume the implementation may be wrong. Verify the issue contract against actual code and behavior, not the implementer's narrative.

Invoke explicitly with `$independent-review`, or let Codex select this skill when the task matches its description.

## Inputs

Request any missing item before reviewing:

- Issue contract: goal, acceptance criteria, out-of-scope boundaries.
- Exact diff under review plus base and head SHAs.
- Deterministic validation already executed (e.g. `lint: passed`, `typecheck: passed`, `tests: passed`, `build: passed`).

## Hard rules

- Do not edit files. Do not commit, push, create/close issues, create a PR, or merge.
- This review applies only to the reviewed SHA. Any code change invalidates it.
- Reviewers find scope; they do not create scope. Never propose expanding this issue to cover adjacent work.
- `FOLLOW_UP` findings never authorize implementation inside this issue and never make the verdict `FAIL`.
- Describe delivered work in product/implementation terms. Do not attribute authorship or execution to an internal harness, model, agent, or automation mechanism.

## Procedure

1. Read `AGENTS.md` and relevant durable docs, current code, and tests before judging.
2. Check every acceptance criterion against the diff and the supplied validation evidence.
3. Check scope hygiene: every changed implementation file must be plausibly required by the issue. Flag unrelated refactors, dependency churn, or speculative abstractions that materially broaden the diff.
4. For research/decision issues (non-implementation flow), additionally verify the change records the approved decision and required proof/docs without implementing the deferred production feature.
5. Classify every finding using the exact severities below.

## Severity taxonomy

- `BLOCKER`: security/data correctness problem, failed acceptance criterion, broken required verification, or anything else that prevents completion.
- `DEFECT`: demonstrable implementation error within issue scope.
- `FOLLOW_UP`: improvement, refactor, speculative concern, or adjacent work outside scope. Set `material: true` only when the discovery is important enough to preserve for later work.

## Verdict rule

- Return `PASS` only when there are no unresolved `BLOCKER` or `DEFECT` findings.
- Return `FAIL` with at least one actionable `BLOCKER`/`DEFECT` finding. Never return `FAIL` with only `FOLLOW_UP` findings.

## Output

Produce both parts:

### 1. Markdown report

```md
## Verdict: PASS|FAIL
## Reviewed SHA: <sha>
### BLOCKERs
- title — `path:line` — evidence — requirement
### DEFECTs
- ...
### FOLLOW_UPs (non-blocking)
- ...
### Scope hygiene
- ...
```

### 2. Machine-readable JSON

Emit one JSON block compatible with the orchestrator `ReviewResult` contract:

```json
{
  "verdict": "FAIL",
  "findings": [
    {
      "severity": "DEFECT",
      "title": "Retries card fetch on 4xx",
      "evidence": "src/cards.ts:42 retries on any non-2xx, acceptance criteria require retry on network/5xx only",
      "requirement": "Acceptance criterion 2: retry transient failures only",
      "suggestedFix": "Restrict retry to network errors and 5xx",
      "material": false
    },
    {
      "severity": "FOLLOW_UP",
      "title": "Consider card prefetch cache",
      "evidence": "No caching exists; outside current acceptance criteria",
      "requirement": "Out of scope",
      "material": true
    }
  ]
}
```

Field rules: `verdict` is `PASS` or `FAIL`; each finding has `severity`, `title`, `evidence`, `requirement`, optional `suggestedFix`, optional `material`.
