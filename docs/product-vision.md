# Product Vision

## Purpose

`dev-orchestrator` is an internal development control plane for running bounded software-development work reliably across coding harnesses, model providers and machines.

It exists to turn a well-structured repository backlog into a repeatable execution system that can work for long periods with minimal owner intervention while preserving explicit decision, verification, review and publication boundaries.

The project may eventually be released as open source, but the immediate goal is to make it genuinely useful for our own development workflow first.

## Vision

A solo founder should be able to define product intent and engineering constraints once, in the repository, and then let development work proceed autonomously until one of two things happens:

1. a real owner-level decision is required; or
2. a reviewed, verified pull request is ready to merge.

The intended experience is:

```text
owner defines backlog + issue contracts
              ↓
dev-orchestrator selects eligible work
              ↓
plans using repository context
              ↓
executes with the appropriate harness/model
              ↓
verifies deterministically
              ↓
reviews independently
              ↓
remediates bounded defects
              ↓
creates a merge-ready PR
              ↓
owner only intervenes for meaningful decisions or merge
```

Over time this should be able to run unattended for hours, including overnight on a dedicated local machine, while remaining recoverable, inspectable and conservative around irreversible actions.

## Core product thesis

Coding models are increasingly capable, but the difficult problem is not simply generating more code.

The useful product is the layer that decides:

- what work is eligible to start;
- what repository context governs that work;
- whether owner input is actually required;
- which model/harness is appropriate for the task and budget;
- what verification must be executed;
- when a second independent reviewer is required;
- which findings may be remediated automatically;
- when the workflow must stop rather than guess;
- what exact commit was reviewed;
- when work is safe to present for merge.

`dev-orchestrator` should therefore remain a **workflow and control-plane product**, not another coding agent.

## Target user

The primary target is initially ourselves: a technical or semi-technical solo founder using AI-assisted development across one or more SaaS repositories.

The workflow assumes the user:

- manages work through GitHub issues and a sequenced backlog;
- wants AI to implement substantial amounts of code;
- still owns product, architecture, security and irreversible decisions;
- wants explicit acceptance and verification criteria;
- wants to supervise work from a phone when away from the development machine;
- cares more about reliable outcomes than fully autonomous theatrics;
- wants the freedom to use different models/providers depending on cost and capability.

If released publicly later, the likely initial audience is similar: solo founders and small engineering teams already using Codex, Claude Code, OpenCode or comparable coding environments.

## Product principles

### 1. Repository is the source of truth

The orchestrator should not invent a parallel project-management system.

The target repository defines:

- backlog order;
- issue acceptance criteria;
- dependencies;
- risk;
- verification requirements;
- workflow requirements;
- durable architecture/product/security decisions;
- repository-specific agent instructions.

The orchestrator compiles those contracts into execution.

### 2. Human judgement is scarce and should be used deliberately

The owner should not approve every plan or reversible engineering choice.

Interrupt only for decisions that materially affect product, architecture, security, data, billing, infrastructure, scope or irreversible behavior, plus explicit production/merge boundaries.

Ordinary implementation ambiguity should be resolved autonomously within repository constraints.

### 3. Deterministic evidence outranks model confidence

A model saying "tests pass" is not evidence.

Where possible, correctness should be established through actual commands, browser execution, migration checks, provider sandboxes, Git state and other inspectable outputs.

Model-backed verification is useful for operating tools and interpreting evidence, not for replacing the evidence itself.

### 4. The code proposed for merge should be the code that was reviewed

Verification and review evidence should be tied to exact Git SHAs.

Any implementation change after review invalidates the relevant review/verification evidence and triggers the required gates again.

### 5. Reviewers may find defects, not create scope

Review findings should remain classified as:

- `BLOCKER` — cannot safely complete;
- `DEFECT` — demonstrably wrong within current scope;
- `FOLLOW_UP` — potentially useful later, but outside current scope.

Only blockers and defects authorize automatic remediation.

### 6. Workflow, harness and model are separate concerns

The architecture should maintain:

```text
repository contract
      ↓
workflow/control plane
      ↓
role + risk → budget class
      ↓
harness adapter
      ↓
provider/model
```

Changing Codex to OpenCode, or OpenAI to DeepSeek/Qwen/Kimi/Claude/local inference, should not change workflow semantics.

### 7. Plugin-native, not plugin-owned

Codex, Claude Code and OpenCode should eventually receive thin native integrations for starting, inspecting and controlling runs.

The durable orchestration core remains standalone so it can:

- continue when the coding UI closes;
- run overnight;
- wait for owner input for hours;
- survive process restarts;
- route different stages to different harnesses/providers;
- later coordinate remote/local workers.

### 8. Cost is a routing constraint, not an afterthought

The orchestrator should prefer the cheapest model that reliably clears the quality threshold for a workflow role.

This means Chinese/open-weight and local models are first-class candidates, not fallback curiosities.

Budget classes remain durable while concrete bindings evolve through evaluation.

### 9. Autonomous does not mean unconstrained

The system should stop when evidence is insufficient, retry budgets are exhausted, scope must materially change, required credentials are unavailable or an owner decision is necessary.

A clean `BLOCKED` state is a feature.

### 10. Public history describes work, not machinery

Commits, changelogs, issues and PRs should describe what changed and how it was verified. They should not advertise which model, coding harness or automation mechanism produced the change.

Internal observability may record those details for evaluation and cost tracking.

## Desired end-state experience

### Interactive use

From any supported coding environment:

```text
/orchestrator-next
/orchestrator-status
/orchestrator-resume
/orchestrator-open-pr
```

The native integration is merely a control surface over the same orchestrator core.

### Unattended use

On a dedicated Mac mini, Mac Studio or other always-on worker:

```text
23:00  start overnight queue
23:10  issue A → local/cheap implementation
00:05  deterministic tests pass
00:15  independent review via a different model family
00:30  PR A ready
00:31  issue B starts
02:10  issue C needs owner product decision
02:11  issue C waits safely
02:12  another independent eligible issue may continue
07:30  owner wakes up to PRs + one decision request
```

The owner can answer a decision from GitHub/mobile without needing to be at the development machine.

## Model and provider strategy

Model choice should be treated as an evaluation problem.

Candidate families may include:

- OpenAI / Codex;
- Anthropic / Claude;
- DeepSeek;
- Qwen;
- Kimi;
- MiniMax;
- GLM;
- other capable hosted models;
- local/open-weight models through Ollama, llama.cpp or OpenAI-compatible endpoints.

The orchestrator should collect enough telemetry to compare models by workflow role rather than generic benchmark score.

Useful metrics include:

- owner-intervention rate;
- acceptance-criterion success;
- deterministic verification pass rate;
- review defect rate;
- remediation cycles;
- scope-creep rate;
- security-bug detection rate;
- latency;
- input/output tokens;
- total model cost per completed issue.

The ideal binding is the cheapest model that consistently clears the quality threshold for that role.

## Harness strategy

The initial implementation uses Codex because that is the current development environment.

The desired progression is:

```text
CodexCliHarness
      ↓
OpenCodeHarness
      ↓
optional ClaudeCodeHarness / other adapters
```

OpenCode is especially important because it can become the multi-provider execution layer for cloud and local models while the orchestrator continues to own the workflow.

Native plugins for Codex, Claude Code and OpenCode should expose the orchestrator rather than duplicate it.

## Local-first long-term direction

Local inference is strategically useful for unattended, high-volume work.

The adoption path should be evidence-driven:

1. local model for low-risk/economy roles;
2. local model for balanced planning/review where it passes evals;
3. local coding model for routine implementation;
4. retain strong cloud escalation for premium/critical work until local models demonstrate equivalent reliability.

This enables a dedicated local machine to work continuously without turning every development action into a cloud inference bill.

The system should remain hybrid rather than ideological: local when it is good enough, cloud when the expected cost of a mistake exceeds the inference savings.

## Multi-repository future

The near-term system intentionally works on one active issue.

Longer term, the orchestrator may coordinate several product repositories and workers:

```text
portfolio backlog
      ↓
eligible issues
      ↓
scheduler
      ↓
┌──────────────┬──────────────┐
│ local worker │ cloud worker │
│              │              │
│ OpenCode     │ OpenCode     │
│ local models │ cloud models │
└──────────────┴──────────────┘
      ↓
reviewed PRs / owner decisions
```

Parallelism should only be added when repository isolation, state persistence and dependency handling are proven reliable.

## Phone and remote-control vision

GitHub is the initial mobile control surface because it already provides authentication, issue context, comments, notifications and PR review.

A dedicated UI may eventually make sense for:

- active runs;
- pending decisions;
- queued work;
- model/cost telemetry;
- review status;
- worker health;
- merge-ready PRs.

Do not build a dashboard until GitHub becomes a real constraint.

## What this should not become

`dev-orchestrator` should not become:

- a generic project-management replacement;
- an IDE;
- another autonomous coding-agent framework with no opinionated workflow;
- a giant prompt library;
- a requirement to use one model vendor;
- an excuse to remove deterministic tests/reviews;
- an automatic production deployer by default;
- a system that silently expands issues or architectural scope;
- a distributed platform before the single-worker workflow is dependable.

## Open-source direction

If the internal system proves useful, the project may be released as open source.

Before that happens, we should aim for:

- a clean install path;
- provider-neutral configuration;
- no private repository assumptions in code;
- documented repository contract and issue template;
- example projects;
- reproducible tests/evals;
- safe default permissions;
- pluggable harnesses;
- clear extension points for providers/local inference;
- no secrets or internal business context in the repository.

The open-source value proposition should be simple:

> Define the work and guardrails in GitHub. Let the orchestrator run the development loop across the models and coding tools you choose, and only interrupt you when your judgement is actually needed.

## Milestone direction

### Phase 1 — Reliable single-repo workflow

- prove the existing Codex flow on real issues;
- harden resume/recovery;
- validate workflow-requirements parsing;
- ensure verification/review evidence is trustworthy;
- keep owner merge as the final boundary.

### Phase 2 — Evaluation and model economics

- record per-stage model usage/cost/latency;
- create representative workflow evals;
- benchmark multiple providers/model families;
- refine budget-class thresholds.

### Phase 3 — OpenCode and cross-provider execution

- implement `OpenCodeHarness`;
- configure cloud and local providers;
- test cross-family independent review;
- begin routing low-risk work to cheaper models.

### Phase 4 — Native integrations

- add thin OpenCode integration first;
- add Claude Code and Codex integrations where useful;
- expose a stable local control API;
- keep core workflow ownership outside plugins.

### Phase 5 — Dedicated autonomous worker

- run the orchestrator continuously on an always-on machine;
- add safe queueing of independent issues;
- support local inference for validated roles;
- improve phone-based supervision and notifications.

### Phase 6 — Portfolio / open-source maturity

- multi-repository scheduling;
- multiple workers;
- stronger telemetry and eval tooling;
- polished installation/configuration;
- remove remaining internal-only assumptions;
- evaluate public open-source release.

## North-star outcome

The project succeeds when development feels less like repeatedly operating coding agents and more like managing a small engineering system.

The owner should spend time on:

- deciding what to build;
- resolving genuinely consequential product/architecture choices;
- reviewing important outcomes;
- merging completed work.

The orchestrator should absorb the repetitive execution loop in between.
