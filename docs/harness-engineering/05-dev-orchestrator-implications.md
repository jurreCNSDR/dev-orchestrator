# Implications for Dev Orchestrator

_Status: synthesis and candidate experiments; not an approved roadmap_

## 1. What the research validates in the current architecture

### External workflow state

**Already present.** The orchestrator owns explicit workflow states, retries, owner decisions, evidence, SHAs and recovery. This matches the broader move in harness research toward state externalization rather than relying on a growing model transcript.

### Deterministic control plane around a probabilistic worker

**Already present.** State transitions, authority, publication and completion semantics belong to Dev Orchestrator; the model/harness performs bounded work. This is a stronger production boundary than giving an agent a generic loop and trusting it to decide when it is done.

### Tool/permission separation

**Already present.** Planning/review are read-only; implementation/remediation are worktree-write; publication is orchestrator-owned. Harness research supports expanding capabilities via tools, but the repo correctly couples that with authority constraints.

### Environment-grounded verification

**Already present.** Deterministic checks, special verification and independent review make completion evidence external to the implementer's confidence.

### Exact artifact/evidence boundary

**Already present.** Verification and reviews are tied to exact Git SHAs; changes invalidate stale evidence. This is a production-quality primitive worth preserving through future provider/harness changes.

### Bounded recovery

**Already present.** Retry budgets, `BLOCKED`, conservative resume and crash-safe publication all follow the correct reliability direction for long-horizon agents.

## 2. Current gaps exposed by the research

### Gap A — run history is operational, not analytical

The state file is designed to recover the current run. It is not a durable normalized history of completed/failed runs suitable for evaluation and learning.

Consequence: the system cannot yet answer which model, prompt, harness, issue class or remediation path performs best over time.

### Gap B — context construction is implicit

Prompts currently assemble issue body, policy, plan, decisions, diff and validation information directly. There is no first-class context compiler, context budget or record of what evidence was selected/omitted.

Consequence: future context pressure, provider switching and prompt optimization will be difficult to measure cleanly.

### Gap C — failure attribution is coarse

The system records blockers and findings but does not yet normalize whether a failure belongs to issue specification, orchestrator runtime, coding harness, model/provider, repository tooling, external environment or evaluator.

Consequence: repeated failures can be observed but not systematically routed to the right repair layer.

### Gap D — evals prove orchestration behavior, not yet harness quality across real tasks

The repository has strong tests and a v0.0.1 dogfood gate. It does not yet have a stable corpus for comparing prompt/context/model/harness variants across representative software tasks.

### Gap E — no versioned learning artifacts

Prompt text lives in source code and future skills/context strategies are only planned concepts. There is no explicit version/provenance model for prompt/context/harness variants.

### Gap F — no historical model/harness performance data

This matters for v0.0.3 routing. Capability classes and fallbacks will be much stronger if backed by repository-specific outcome history rather than intuition.

## 3. Recommended sequence

The research does **not** justify inserting a large self-improvement subsystem into v0.0.1. The safer sequence is:

```text
v0.0.1 reliable single-issue loop + real dogfood
        ↓
normalized run events and failure attribution
        ↓
stable workflow-level eval corpus
        ↓
explicit context/handoff versioning
        ↓
model/harness routing informed by measured history
        ↓
offline prompt/context optimization experiments
        ↓
only then consider skill/harness-code optimization
```

This sequence avoids building an optimizer before there is an objective to optimize.

## 4. Candidate experiments / backlog proposals

These are proposals for later refinement, not approved tickets.

### Experiment 1 — Minimal run-event ledger

**Goal:** retain a compact append-only record for completed/blocked/failed runs without replacing the current recovery state.

Capture at minimum:

- run/repository/issue identifiers;
- start/end and outcome;
- stage transitions;
- model/harness role and version;
- SHAs;
- verification/review outcomes;
- retry counts;
- owner interventions;
- classified failure/blocker;
- usage/cost where available.

**Why first:** nearly every later harness-learning idea depends on this evidence.

**Likely roadmap fit:** v0.0.2 session reporting or v0.0.3 invocation telemetry, depending on scope.

### Experiment 2 — Failure ownership taxonomy

**Goal:** classify 20–50 real/fake dogfood failures into a small set of repair owners and failure types.

Do this manually first. If the taxonomy is not useful to a human, automating it will not help.

**Likely roadmap fit:** v0.0.2 session-health events / v0.0.3 telemetry.

### Experiment 3 — Workflow eval corpus

**Goal:** create a small versioned fixture set covering low-risk implementation, ambiguous issue, owner decision, verification failure, security review defect, interruption/recovery and publication retry.

Evaluate orchestration correctness separately from real-model task quality.

**Likely roadmap fit:** after v0.0.1 dogfood, before serious routing optimization.

### Experiment 4 — Versioned context compiler prototype

**Goal:** for one stage such as review, replace direct prompt assembly with a deterministic function that emits:

```text
context manifest
selected evidence
omitted/truncated evidence
budget estimate
prompt template version
```

Compare outcome, tokens and review quality against the current path.

Do not generalize until the experiment shows value.

### Experiment 5 — Structured cross-session handoff replay

This is already planned conceptually in v0.0.3. Test it by forcing a model/harness handoff mid-fixture and verifying that a new worker can continue using only durable structured state plus repository evidence, without raw transcript replay.

### Experiment 6 — Offline prompt optimization

After enough traces exist, choose one narrow role (for example independent review) and compare:

- current prompt;
- manually revised prompt;
- optimizer-generated candidates.

Use a frozen eval set and require no regression on false-pass/scope-drift metrics. Owner approves any promoted prompt.

### Experiment 7 — Recursive repository investigation

For a deliberately large research/planning task, let the parent planner delegate bounded read-only investigations to sub-agents that return structured evidence. Compare context usage and plan quality with a single-agent baseline.

Do not use this for ordinary issues unless it wins materially.

## 5. Ideas that should explicitly stay out of scope for now

### Live self-modification

Do not allow the running orchestrator to rewrite its own prompts, routing rules, authority, state machine or code and continue immediately. This conflicts with current self-modification policy and creates an unreviewed control-plane change.

### Autonomous skill-library evolution

Without provenance, validation and rollback, an evolving skill library becomes a supply-chain surface. Research also shows that bad patterns can propagate through skill-generation systems.

### Multi-agent-by-default execution

There is no evidence that routine issues need several cooperating agents. Coordination cost can reduce performance. Keep roles purposeful.

### Long-term semantic memory over raw transcripts

Persisting/retrieving unbounded conversations would duplicate state, weaken provenance and complicate privacy/context control. Prefer structured facts, artifacts and versioned summaries/handoffs.

### Optimizing for benchmark scores before dogfooding

The product target is trustworthy engineering throughput with low owner attention, not an abstract agent benchmark. Real repository dogfood should remain the primary source of product evidence.

## 6. Architectural principle to carry forward

A useful synthesis of the research and current product philosophy is:

> **Models propose and execute; the harness structures context and tools; the orchestrator owns authority, state and evidence; evaluation decides which system changes deserve promotion.**

That keeps Dev Orchestrator compatible with increasingly capable/self-improving harnesses without giving those harnesses unilateral control over production engineering policy.