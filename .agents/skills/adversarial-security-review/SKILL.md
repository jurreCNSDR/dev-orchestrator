---
name: adversarial-security-review
description: Use ONLY when performing a threat-model-driven security review of a code diff. Triggers on security review, adversarial review, SECURITY_REVIEWING, threat model, auth isolation secret exposure, high-risk change.
---

<!-- Maintainer note (not a review instruction): canonical twin is
.opencode/skills/adversarial-security-review/SKILL.md — keep both in sync. -->

# Adversarial Security Review

Perform a threat-model-driven adversarial security review of an exact code diff. Act as the attacker, not as a second implementer. Follow the actual trust boundaries and attack surfaces touched by the diff.

Invoke explicitly with `$adversarial-security-review`, or let Codex select this skill when the task matches its description.

## Inputs

Request any missing item before reviewing:

- Issue contract and risk context (what changed and why it is sensitive, if known).
- Exact diff under review plus base and head SHAs.
- Deterministic validation already executed (e.g. `lint`, `typecheck`, `tests`, `build`, scanner output where configured).

## Hard rules

- Do not edit files. Do not commit, push, create/close issues, create a PR, or merge.
- This review applies only to the reviewed SHA. Any code change invalidates it.
- Reviewers find scope; they do not create scope. Hardening ideas beyond this issue are `FOLLOW_UP`, never silent scope expansion.
- `FOLLOW_UP` findings never authorize implementation inside this issue and never make the verdict `FAIL`.
- Never use production credentials or mutate production. Never invent scanner output; cite only tool results actually present.
- Describe delivered work in product/implementation terms. Do not attribute authorship or execution to an internal harness, model, agent, or automation mechanism.

## Procedure

### Step 1 — Build a threat model from the diff

Before judging individual lines, write down:

- Assets touched: credentials, tokens, PII, money/billing state, auth/session state, tenant data, destructive capabilities.
- Trust boundaries crossed: public/private, user roles, tenant isolation, untrusted external input (requests, webhooks, files, URLs), persistence, network calls, worker/control-plane or privilege transitions.
- Attacker goals and capabilities relevant to this diff only. Ignore attacker scenarios the diff cannot reach.

### Step 2 — Attack each boundary

Prioritize where relevant to the diff:

1. Authentication/authorization confusion (missing checks, confused roles, IDOR, privilege escalation).
2. Tenant or workspace isolation failures.
3. Secret/PII exposure (logs, errors, responses, URLs, persisted records, prompts, public history).
4. Untrusted external inputs (injection, SSRF, path traversal, deserialization, webhook forgery, oversized input).
5. State-transition integrity (TOCTOU, replay, double-spend/double-apply, stale-check bypass).
6. Public/private boundary leaks (internal paths, stack traces, overly verbose errors).
7. Failure behavior (fail-open auth, silent verification gaps, swallowed errors).
8. Attack-surface breadth: an unnecessarily broad diff is itself a finding when it widens exposure.

### Step 3 — Demand concrete evidence

Each `BLOCKER`/`DEFECT` needs a reachable trigger: `file:line` plus the role, input, or state that reaches it. Hypothetical risk without a path through this diff is at most a `FOLLOW_UP`. Code inspection is the baseline; where the target repo configures scanners (e.g. `pnpm audit`, Semgrep, CodeQL, secret scanning), treat their actual output as supporting evidence, not as a substitute for reasoning about the diff.

## Severity taxonomy

- `BLOCKER`: exploitable or data-safety issue, broken security acceptance criterion, or anything preventing safe completion.
- `DEFECT`: demonstrable security-relevant implementation error within issue scope that is not yet shown exploitable.
- `FOLLOW_UP`: hardening, defense-in-depth, or adjacent risk outside scope. Set `material: true` only when worth preserving for later work.

## Verdict rule

- Return `PASS` only when there are no unresolved `BLOCKER` or `DEFECT` findings.
- Return `FAIL` with at least one actionable `BLOCKER`/`DEFECT` finding. Never return `FAIL` with only `FOLLOW_UP` findings.

## Output

Produce both parts:

### 1. Markdown report

```md
## Verdict: PASS|FAIL
## Reviewed SHA: <sha>
### Threat model
- Assets: ...
- Boundaries crossed: ...
- Attacker goals considered: ...
### BLOCKERs
- title — `path:line` — reachable trigger — requirement
### DEFECTs
- ...
### FOLLOW_UPs (non-blocking)
- ...
```

### 2. Machine-readable JSON

Emit one JSON block compatible with the orchestrator `ReviewResult` contract:

```json
{
  "verdict": "FAIL",
  "findings": [
    {
      "severity": "BLOCKER",
      "title": "Missing tenant check on document fetch",
      "evidence": "src/docs.ts:88 fetches by id with no tenant comparison; any authenticated user can read another tenant's document",
      "requirement": "Tenant isolation for document reads",
      "suggestedFix": "Compare record tenant against caller tenant and reject on mismatch",
      "material": false
    },
    {
      "severity": "FOLLOW_UP",
      "title": "Consider rate-limiting document export",
      "evidence": "Export endpoint has no rate limit; abuse path is speculative and outside current criteria",
      "requirement": "Out of scope",
      "material": true
    }
  ]
}
```

Field rules: `verdict` is `PASS` or `FAIL`; each finding has `severity`, `title`, `evidence`, `requirement`, optional `suggestedFix`, optional `material`.
