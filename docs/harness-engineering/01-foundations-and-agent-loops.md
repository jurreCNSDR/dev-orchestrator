# Foundations and Agent Loops

_Status: research reference_

## 1. The core lesson: the model is only one part of the system

**Source-backed finding.** The Harness Engineering collection traces a progression from a bare prompt/sampling loop to systems with tools, environment feedback, memory, sub-agents and adaptive harnesses. The recurring result is that changing the system around a fixed model can materially change capability. See the collection overview and its sequence from GPT-style prompting through WebGPT, Toolformer, ReAct, InterCode, Voyager, MemGPT and later adaptive harnesses.

Sources: [Harness Engineering collection](https://academy.dair.ai/papers/collections/harness-engineering), [WebGPT](https://arxiv.org/abs/2112.09332), [Toolformer](https://arxiv.org/abs/2302.04761), [ReAct](https://arxiv.org/abs/2210.03629), [InterCode](https://arxiv.org/abs/2306.14898).

**Dev Orchestrator interpretation.** This supports the repository's current separation of control plane, coding harness and model/provider. The durable product value should live in orchestration semantics and evidence, not in assumptions about one model vendor.

## 2. Tools expand the action space; the harness must bound them

**Source-backed finding.** Toolformer and WebGPT show that model capability changes when external actions become available. ReAct combines reasoning, action and observation into an iterative loop. InterCode makes environment execution feedback central for coding agents.

The important production implication is not merely “give the model more tools.” Every tool extends what the system can do and therefore expands its failure and authority surface.

**Dev Orchestrator interpretation.** The current repository already applies this idea conservatively:

- planning/review are read-only;
- implementation/remediation write only inside an isolated worktree;
- verification has a separate semantic role;
- publication remains orchestrator-owned;
- the model cannot declare itself merge-ready.

That is stronger than a generic ReAct-style loop because action authority is encoded outside the model.

## 3. Planning and execution should be different responsibilities

**Source-backed finding.** ReAct demonstrates the value of iterative action/observation rather than one-shot generation. Long-horizon agent work since then increasingly separates task state, planning, execution and feedback rather than relying on one unstructured transcript.

**Dev Orchestrator interpretation.** The explicit `plan → implement → verify → review → remediate` workflow is a good fit. A useful principle is:

> The model may propose the next action; the orchestrator decides which class of action is currently legal.

This keeps state transitions deterministic even when model reasoning is probabilistic.

## 4. Real environment feedback is more valuable than self-confidence

**Source-backed finding.** Self-Refine shows that model-generated critique can improve outputs cheaply. Reflexion goes further by incorporating actual environment feedback from failed trajectories. InterCode grounds coding work in executable feedback.

Sources: [Self-Refine](https://arxiv.org/abs/2303.17651), [Reflexion](https://arxiv.org/abs/2303.11366), [InterCode](https://arxiv.org/abs/2306.14898).

Self-critique is therefore useful, but weaker than external evidence.

**Dev Orchestrator interpretation.** The current hierarchy is correct:

```text
model self-check
    < independent model review
    < deterministic executable checks / environment evidence
```

The system should continue to use self-verification as a worker aid, not as completion evidence.

## 5. Failure should become state, not disappear into a transcript

**Source-backed finding.** Reflexion's important idea is that failed episodes can produce reusable signal. Later harness research expands this into persistent histories, skills, traces and explicit state.

**Dev Orchestrator interpretation.** `BLOCKED`, retry counters, owner decisions, findings and SHA-bound evidence already convert failures into durable operational facts. This is a strong base for future learning because a failed run can be classified rather than treated as an opaque conversation.

The missing step is preserving normalized historical outcomes after a run finishes so that failures can be compared across runs.

## 6. Bounded loops beat “keep trying until it works”

Long-running agents are vulnerable to repeated retries, context drift, compounding bad assumptions and resource exhaustion. Dev Orchestrator's bounded verification-remediation and review-remediation cycles are therefore a production-strength pattern even where individual research systems use more open-ended iteration.

A useful invariant is:

> Every feedback loop must have a measurable success condition, an invalidation rule, and a finite stop condition.

Current examples already satisfy this:

- deterministic checks have pass/fail output;
- review findings authorize only bounded in-scope remediation;
- code changes invalidate prior evidence;
- exhausted budgets end in `BLOCKED`.

## 7. What not to copy literally

Several papers demonstrate capability improvements under benchmark conditions, but benchmark agent loops often assume broader autonomy than Dev Orchestrator should currently permit. Do not infer from ReAct, Reflexion or open-ended agent work that:

- every model should see every tool;
- the model should own the workflow state machine;
- retries should be open-ended;
- a model's internal critique is enough for completion;
- tool access should be optimized before authority is defined.

For this repo, reliability comes from keeping the probabilistic worker inside a deterministic envelope.