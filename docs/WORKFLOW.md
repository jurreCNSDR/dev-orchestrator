# Workflow

## Operating principle

Automate execution and ceremony; interrupt the owner only for decisions that materially change product, architecture, security, data, billing, infrastructure or irreversible behavior.

A plan is not itself an approval gate.

## Default run

```text
BACKLOG
  ↓
select next open issue
  ↓
plan
  ↓
owner decision required?
  ├─ yes → WAITING_FOR_OWNER → resume after explicit answer
  └─ no
       ↓
implement
       ↓
self verification
       ↓
fresh independent review
       ↓
review findings?
  ├─ BLOCKER/DEFECT → remediate → fresh re-review (bounded)
  └─ FOLLOW_UP only / PASS
       ↓
final deterministic verification
       ↓
create/update project records
       ↓
push issue branch
       ↓
create merge-ready PR
```

## Owner gate

The planner must return `NEEDS_OWNER` only when the issue cannot be implemented without a decision reserved for the repository owner.

Allowed categories:

- product
- architecture
- security
- data
- billing
- infrastructure
- irreversible behavior

Minor reversible ambiguity must be resolved using the smallest repository-consistent interpretation.

## Review contract

Review findings are classified as:

- `BLOCKER` — security/data correctness, broken acceptance criterion, or validation failure that prevents completion
- `DEFECT` — demonstrable implementation error within issue scope
- `FOLLOW_UP` — improvement, refactor, speculative concern or adjacent work outside issue scope

Only `BLOCKER` and `DEFECT` findings authorize automatic remediation.

A reviewer does not create product scope.

## Independence

Every review starts in a fresh harness session. The reviewer receives:

- issue contract
- repository instructions/docs needed to judge the change
- current code
- diff against the base branch
- concrete validation results

The reviewer must not receive the implementer's chain of reasoning or persuasive completion narrative.

## Review limit

Default maximum remediation cycles: 2.

After the limit, the run transitions to `BLOCKED` and requires owner attention.

## Completion boundary

V1 completion means **merge-ready**, not merged.

Before `READY_TO_MERGE`:

- issue acceptance criteria are satisfied
- required automated checks pass
- required browser/migration/security checks are accounted for
- independent review has no unresolved BLOCKER/DEFECT finding
- the branch contains only in-scope work
- the PR describes observable changes and validation evidence

The owner merges from GitHub.

## Public-history hygiene

Commit messages, changelog entries, issue comments and PR descriptions describe the work and evidence. They must not mention the internal coding tool, model, agent or automation mechanism.
