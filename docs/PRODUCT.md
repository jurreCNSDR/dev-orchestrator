# Dev Orchestrator — Product

_Status: internal pre-release_

_Target milestone: **v0.0.1**_

## 1. Purpose

Dev Orchestrator turns approved product and engineering intent into verified software changes while keeping product direction, design direction and consequential decisions with the repository owner.

The long-term operating model is that the owner can work primarily as a **product manager and designer**: define the problem, desired behavior, UX, constraints, priorities and acceptance criteria, then let Dev Orchestrator translate that approved intent into the engineering loop required to produce a trustworthy result.

The problem is not that coding models cannot write code. The problem is that the owner still has to act as the orchestration layer:

```text
choose issue
→ construct the right prompt
→ choose model/tool
→ start coding agent
→ babysit progress
→ notice usage/context/rate-limit problems
→ switch model/provider when needed
→ review output
→ run checks
→ ask for fixes
→ decide whether the work is actually safe
→ create/inspect/merge PR
```

The desired operating model is:

```text
customer/support/product/design intent
        ↓
owner defines desired outcome + UX + constraints
        ↓
Dev Orchestrator refines approved work
        ↓
owner approves scope/backlog changes
        ↓
execution-ready work
        ↓
plan → implement → verify → review → remediate
        ↓
verified PRs / useful blocked handoffs
        ↓
owner focuses on product, design and consequential decisions
```

North-star description:

> **Turn approved product intent and an engineering backlog into verified, secure and maintainable software through a model-agnostic engineering control plane, so the human can focus on product and design rather than babysitting coding agents.**

The immediate goal is personal use. External/open-source/commercial use is a later decision.

---

## 2. Primary user

The first user is the repository owner: a solo founder using coding agents to build SaaS products.

The workflow assumes the user:

- manages product work through GitHub issues and a sequenced backlog;
- uses coding harnesses such as Codex and may later use Claude Code/OpenCode;
- wants to spend more time on roadmap, customer feedback, product decisions and design;
- wants to describe desired product behavior and UX without manually translating every requirement into low-level engineering instructions;
- wants implementation to continue without constant terminal supervision;
- wants to monitor progress and answer material decisions from GitHub/GitHub Mobile where practical;
- wants to inspect diffs and evidence before trusting/merging work;
- values correctness over maximum autonomous throughput;
- expects models/providers to become increasingly interchangeable commodities.

Possible later users include other solo developers, small AI-native teams and operators running dedicated always-on development machines. These are not v0.0.1 requirements.

---

## 3. Product boundary

### The owner owns

- what gets built;
- prioritization and roadmap;
- approval of new backlog items or issue splits;
- material product decisions and desired user behavior;
- UX/design direction and material design trade-offs;
- material architecture/security/data/billing/infrastructure decisions;
- authority expansion;
- self-modification of Dev Orchestrator;
- exceptions to configured safety boundaries;
- merge for v0.0.1.

### Dev Orchestrator owns

- work intake from the configured project system;
- issue readiness/refinement;
- implementation planning and engineering decomposition inside owner-approved scope;
- deterministic preflight;
- workflow state;
- risk/effective-policy compilation;
- owner decision gates;
- harness/model routing policy;
- context/session handoff boundaries;
- deterministic verification;
- browser/user-flow verification when policy requires it;
- independent review routing;
- bounded remediation;
- recovery/checkpoints;
- branch/PR publication;
- concise evidence and blocked handoffs.

### Coding harnesses own

- repository/code investigation;
- detailed implementation planning;
- file edits;
- tests;
- debugging;
- implementation problem-solving inside approved scope.

The coding harness is the execution worker. It is not the source of truth for workflow state, authority or completion.

---

## 4. Product principles

### Repository is authoritative

Durable product/engineering constraints live in the target repository. Dev Orchestrator must inspect repository evidence before asking the owner questions.

For v0.0.1 GitHub is the project-management/control surface:

- GitHub issue = bounded unit of work;
- `docs/BACKLOG.md` = intended execution sequence;
- repository docs/`AGENTS.md` = durable context and constraints;
- PR = review/merge surface.

Linear/Notion/other systems may be adapters later.

### Human owns the roadmap

Dev Orchestrator may propose:

- a rewritten issue;
- an issue split;
- a prerequisite;
- a follow-up issue.

It must not silently create/reprioritize roadmap work. Backlog mutation requires explicit owner approval.

### Inspect before asking

When a ticket is underspecified, the system first inspects relevant repository docs, code and tests. It asks only questions that remain materially unresolved.

### Models are commodities

Workflow semantics must not depend on one model vendor.

Long term, projects should be able to define model capability classes and approved fallbacks. Routing may consider provider availability, usage limits, context capacity, health, budget and repository-specific performance.

v0.0.1 uses Codex as the first harness and does not attempt full multi-provider routing yet.

### Deterministic evidence beats model confidence

A model saying work is correct is not evidence.

Configured tests/checks run directly and their results are authoritative. Relevant user-facing/browser, migration or external-service verification is required when policy demands it.

### Independent verification matters

The implementer must not be the only source claiming its work is correct.

Tests always provide an independent mechanism. Meaningful work should normally receive a fresh independent review. Critical/security-sensitive work may require a dedicated adversarial review.

### Product and design intent remain human-owned

Dev Orchestrator may infer routine engineering implementation details from approved product intent, repository context and existing design conventions. It must not silently redefine the requested user behavior, invent a new product direction or make a material UX trade-off that changes the owner's intent.

The desired long-term split is:

```text
owner
  → what / why / desired experience / important constraints

Dev Orchestrator
  → how / implement / test / review / recover

owner
  → consequential decisions / final acceptance / release authority
```

### Security, scalability and UX need evidence

Labels such as "secure", "scalable" or "good UX" are not completion evidence by themselves.

Where relevant, the workflow should prefer measurable or inspectable proof: authorization tests, dependency/static-security tooling, load/performance checks, browser/E2E flows, accessibility checks, screenshots/traces and adversarial review. AI judgment can identify risks and hypotheses, but it should not replace deterministic evidence where deterministic evidence is available.

### Exact-code evidence

Verification/review evidence belongs to an exact Git SHA. Code changes invalidate evidence that no longer applies.

### Conservative autonomy

The primary failure to avoid is:

> **The system confidently completes work that is wrong.**

Default invariant:

> **When uncertain, do less and ask.**

The system may refuse to auto-complete work even when configuration appears permissive.

### Self-modification requires approval

Dev Orchestrator must never autonomously change its own code, authority boundaries, execution policy or routing rules and then continue under the changed rules without explicit owner approval.

---

## 5. Optimization order

When goals conflict, optimize in this order:

1. **Quality floor** — do not lower correctness/safety below configured thresholds.
2. **Owner attention** — reduce unnecessary interventions and babysitting.
3. **Cost** — use economical approved execution when quality is preserved.
4. **Throughput** — maximize completed work within the above constraints.

Speed is useful, especially interactively, but is secondary for overnight work.

---

## 6. v0.0.1 core workflow

v0.0.1 proves one trustworthy vertical loop:

```text
rough GitHub issue
        ↓
optional `refine <issue>`
        ↓
explicit issue OR next backlog issue
        ↓
deterministic preflight
        ↓
effective workflow/risk policy
        ↓
plan
        ├─ material unresolved decision → owner gate
        └─ ordinary reversible choice → continue
        ↓
Codex implementation in isolated worktree
        ↓
baseline deterministic verification
        ↓
checkpoint commit
        ↓
required special verification
(browser/E2E, migration, external service, etc.)
        ↓
required fresh independent/security review
        ↓
BLOCKER/DEFECT?
        ├─ yes → bounded remediation → reverify/rereview
        └─ no
        ↓
final deterministic verification
        ↓
assert reviewed implementation SHA
        ↓
finalize repository records
        ↓
push issue branch + create/reuse PR
        ↓
READY_TO_MERGE
        ↓
owner inspects diff and merges
```

A failed or exhausted workflow produces a useful `BLOCKED` handoff rather than guessing or looping forever.

---

## 7. v0.0.1 CLI experience

The intended operator surface is CLI-first.

Target commands/concepts:

```text
dev-orchestrator refine <issue>
dev-orchestrator run <issue>
dev-orchestrator run --backlog
dev-orchestrator status
dev-orchestrator resume
```

Exact command syntax may evolve while preserving these jobs.

### `refine`

- inspect repository first;
- propose a complete implementation-ready issue;
- surface unresolved material questions;
- propose split/prerequisite when warranted;
- preview changes;
- update GitHub only after explicit approval.

### `run`

- run one explicitly selected issue or the next backlog item;
- use the same safety/verification/review path regardless of selection method.

### `status`

Show a compact operational summary rather than requiring the owner to read raw JSON:

- issue and state;
- branch/worktree;
- durable checkpoint/SHAs;
- validation/review status;
- owner decision/blocker;
- PR link when available.

### `resume`

After restart/interruption:

- load durable state;
- show what was recovered;
- identify the next safe action;
- refuse to guess through ambiguous partial writes.

---

## 8. Work-item contract

v0.0.1 uses GitHub issues shaped like the portfolio/ROI Calculator workflow:

```md
## Phase

## Goal

## Why now

## Relevant repo docs

## Acceptance criteria

## Out of scope

## Dependencies / blocked by

## Risk

## Verification requirements

## Workflow requirements
```

Issues describe **what must become true**. They should not dictate implementation details unless a durable decision requires them.

Repository-level defaults may reduce repeated workflow metadata, but the effective policy must always be explicit/inspectable before write-capable execution.

---

## 9. v0.0.1 acceptance criteria

v0.0.1 is useful enough for regular personal use when:

- a fresh clone installs and validates deterministically;
- one explicit GitHub issue can be refined and/or executed from the CLI;
- the next backlog issue can still be selected for unattended use;
- dependencies and unsafe preflight conditions block before implementation;
- owner decisions pause safely and can be answered through GitHub;
- implementation occurs in an isolated worktree/branch;
- lint/typecheck/tests/build or repository-configured equivalents actually run;
- required independent review executes against the real diff/SHA;
- BLOCKER/DEFECT findings trigger bounded remediation and re-review;
- FOLLOW_UP findings do not silently expand scope;
- interrupted runs recover conservatively from durable state;
- finalization/push/PR creation is safe to retry;
- the owner receives a useful status/handoff instead of raw orchestration noise;
- the generated PR is merge-ready but not merged automatically;
- the owner can inspect the exact diff before merge;
- the workflow completes at least three real low/normal-risk ROI Calculator issues without hidden manual orchestration.

---

## 10. v0.0.1 non-goals

Do not build these before the first loop is proven:

- web dashboard;
- hosted control plane;
- multi-user/team functionality;
- daemon/background service management;
- Slack/Discord/Telegram integrations;
- Linear/Notion/Jira adapters;
- OpenCode/Claude Code harnesses;
- direct provider/OpenRouter execution;
- cross-provider automatic failover;
- model benchmarking/learning;
- automatic cost optimization;
- parallel issue execution;
- multi-repository scheduling;
- automatic issue creation/backlog growth;
- automatic merge;
- deployment/production mutation;
- local-model execution;
- containers/VM isolation solely for hypothetical future needs.

These remain future hypotheses, not implied commitments.

---

## 11. Later product hypotheses

After v0.0.1 is trustworthy, evaluate in roughly this order based on real pain:

- model capability classes with explicit primary/fallback routes;
- provider health/quota/context-aware routing;
- hard per-run/night/month budgets;
- OpenCode as a multi-provider/local execution harness;
- structured context compaction/handoff between models;
- first-class Playwright-backed browser/E2E verification with screenshots/traces and failure evidence tied to exact SHAs;
- daemon/always-on operation;
- GitHub-first remote monitoring/decisions so routine unattended runs can be supervised from a phone without a custom dashboard;
- post-merge issue-branch/worktree cleanup;
- higher-level product/design-intent refinement that can propose bounded implementation slices while requiring owner approval before issue creation or backlog mutation;
- messaging integrations for decisions/notifications;
- authority levels such as observe → implement → PR → low-risk auto-merge;
- CI/review-comment follow-up after PR creation;
- safe parallel execution of demonstrably independent issues;
- repo-specific model performance history/evals;
- local inference workers;
- hosted persistence and team coordination.

### Hypothesis: optimize successful trajectories, not headline model quality

For long-horizon engineering work, the relevant unit of performance is not a single model answer. It is the complete trajectory from issue understanding through planning, implementation, tool use, verification, remediation and final review.

A cheaper or free model may be the better default worker when it is sufficiently reliable at bounded implementation steps, even if a frontier model scores higher on generic or one-shot coding benchmarks. Conversely, a very capable model that frequently loses scope, stops early, mishandles tools or requires human recovery may be more expensive per successfully completed issue.

The product should therefore test a routing ladder rather than assume one globally best model:

```text
work item
  ↓
classify role / risk / required capability
  ↓
cheapest approved worker likely to clear the role threshold
  ↓
deterministic verification
  ↓
pass ───────────────→ independent review / next stage
  ↓ fail / stall / repeated remediation
structured handoff
  ↓
stronger approved worker
  ↓
verification again
  ↓
frontier escalation only when the cheaper route cannot safely complete
```

The thesis to validate is:

> **A reliable low-cost worker plus evidence-driven escalation can achieve near-frontier completion quality at materially lower cost than assigning every stage to a frontier model.**

This must remain evidence-driven. Free-model status, public benchmark rank, provider marketing and anecdotal enthusiasm are discovery signals only; they are not routing policy.

### Hypothesis: harness quality can change model rankings

Coding performance is a property of the **model + harness + prompt/context strategy + tools + verification loop**, not the model alone. The same model may perform materially differently in OpenCode, Codex, Claude Code or another agent scaffold.

Repository-specific evaluation should therefore compare routes such as `OpenCode + model A` against `Codex + model B`, not merely compare bare model names. Harness-specific tool reliability, structured-output compliance, isolation, cancellation and session behaviour belong in the score.

### Evaluation dimensions for long-horizon coding

When model evaluation becomes active product work, prioritize real completed engineering trajectories and measure at minimum:

- issue completion rate without owner intervention;
- longest successful autonomous trajectory before owner intervention;
- first-pass deterministic verification rate;
- final deterministic verification rate;
- independent-review defect/blocker rate;
- remediation cycles required;
- scope violations and unnecessary file changes;
- tool/permission/structured-output failures;
- premature completion or false-success claims;
- interruption and recovery behaviour;
- context exhaustion/stall frequency;
- wall-clock time;
- input/output/cache usage where available;
- total known or estimated cost per successfully completed issue.

Public benchmarks such as SWE-Bench-family and terminal/agent benchmarks can help shortlist candidates, but they should not outrank repository-specific evidence.

### Initial model-routing candidates to test

OpenCode's free models make it possible to test the routing thesis with almost no marginal inference cost. Candidate roles should be treated as hypotheses, not hardcoded product decisions:

- **MiMo-V2.5 Free** — candidate dependable default implementation/remediation worker;
- **Muse Spark 1.3 Contributor Free** — candidate higher-capability free worker for complex implementation or escalation;
- **Big Pickle** — candidate repository-analysis, implementation and second-opinion worker;
- **Ling 3.0 Flash Fin Free** — candidate fast bounded executor/reviewer where its specialization does not hurt quality;
- **Nemotron 3 Ultra Free** — experimental route whose real harness reliability should be validated before trust;
- **Nemotron 3.5 Lightning Free** — candidate cheap router/triage/simple-task worker rather than primary long-horizon engineer;
- **Kimi** — candidate strong economical paid/open-weight escalation tier;
- **OpenAI and Claude frontier models** — candidate final escalation, complex reasoning and/or independent-review tiers where cheaper routes do not clear the required threshold.

The default route must not be selected from this list until representative repository tasks have been replayed under comparable harness conditions.

No item above should enter the implementation backlog merely because it is described here.

---

## 12. Success measure

The product succeeds internally when development feels less like operating coding agents and more like managing an engineering system.

The owner should increasingly spend time on:

- customers and feedback;
- roadmap/prioritization;
- product specification and design;
- writing/approving good tickets or higher-level feature briefs;
- consequential decisions;
- inspecting important diffs/outcomes.

The orchestrator should absorb the routine execution loop between approved work and trustworthy PRs.
