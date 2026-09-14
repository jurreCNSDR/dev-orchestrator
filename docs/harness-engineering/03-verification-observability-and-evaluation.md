# Verification, Observability and Evaluation

_Status: research reference_

## 1. Verification is part of the harness, not an afterthought

**Source-backed finding.** Interactive coding and agent systems improve when they can act in an environment and receive objective execution feedback. InterCode makes this explicit for coding. Reflexion demonstrates that failed trajectories become more useful when environment feedback is preserved. The broader Harness Engineering collection repeatedly shifts capability from “generate once” toward “act, observe, verify, update.”

Sources: [InterCode](https://arxiv.org/abs/2306.14898), [Reflexion](https://arxiv.org/abs/2303.11366), [Harness Engineering collection](https://academy.dair.ai/papers/collections/harness-engineering).

**Dev Orchestrator interpretation.** The current separation between model output and deterministic checks is one of the strongest parts of the architecture. Keep it. A worker's `COMPLETED` result means “ready to be checked,” not “correct.”

## 2. Evidence must bind to the exact artifact that was evaluated

This repository already goes beyond many generic agent designs by binding verification and review to exact Git SHAs. Any implementation change invalidates evidence that no longer applies.

That is the right production model because it turns verification from conversational belief into an auditable relation:

```text
artifact SHA -> check/review -> result -> timestamp / provenance
```

A future observability layer should preserve this relation rather than collecting only stage-level logs.

## 3. Traces need structured events, not only raw logs

**Source-backed finding.** Newer harness-optimization work such as GEPA, Meta-Harness, Continual Harness and Harness-R1 learns from trajectories and failed traces. This only becomes useful when runs contain enough information to understand what happened.

Sources: [Harness Engineering collection](https://academy.dair.ai/papers/collections/harness-engineering), [Harness-R1](https://academy.dair.ai/papers/harness-r1).

**Dev Orchestrator interpretation.** Before attempting any self-improvement, introduce a normalized event/trace schema. Useful events include:

```text
run_started
stage_started / stage_finished
model_invocation_started / finished
context_compiled
model_or_harness_failure
owner_decision_requested / answered
command_check_finished
special_verification_finished
review_finished
remediation_started / finished
publication_finished
run_blocked / failed / ready_to_merge
```

Each event should carry stable dimensions where known:

- repository / issue / run id;
- stage and role;
- harness/provider/model/profile;
- prompt/context version identifiers;
- exact SHA where applicable;
- duration;
- token/usage/cost data where available;
- retry count;
- outcome/failure category;
- evidence reference rather than unbounded payload duplication.

This is observability for engineering decisions, not a requirement to add a hosted telemetry service.

## 4. Failure attribution matters more than aggregate success rate

**Source-backed finding.** The 2026 `Model or Harness` work argues that system-level success/failure labels are insufficient because the same visible failure may belong to the model, harness, tool, memory, environment or evaluator. It proposes component/edge-oriented failure attribution and reports that automated classification can agree meaningfully with human labels.

Source: [Model or Harness](https://academy.dair.ai/papers/model-or-harness).

**Dev Orchestrator interpretation.** Add a small failure taxonomy before collecting thousands of opaque traces. Candidate top-level ownership:

```text
work-item/specification
orchestrator-policy
orchestrator-runtime
coding-harness
model/provider
repository/tooling
external-service/environment
verification/evaluator
human-decision dependency
```

Candidate failure types underneath those owners:

```text
invalid-context
context-exhaustion
tool-unavailable
timeout
rate-limit
structured-output-invalid
incorrect-plan
implementation-defect
scope-drift
verification-failure
review-failure
ambiguous-write-state
publication-reconciliation
external-blocker
```

Keep the taxonomy small initially. Its purpose is to decide where a repair belongs.

## 5. Evals should reflect the product objective

**Source-backed finding.** `Measuring AI Ability to Complete Long Software Tasks` reframes capability around the time horizon of tasks a system can complete successfully. The collection uses this to show why harness improvements matter even with unchanged model weights.

Source: [Harness Engineering collection, paper 21](https://academy.dair.ai/papers/collections/harness-engineering).

**Dev Orchestrator interpretation.** A benchmark that measures only generated-code correctness misses the product goal. Dev Orchestrator needs workflow-level evals such as:

- issue reaches `READY_TO_MERGE` without hidden manual orchestration;
- acceptance criteria pass;
- no evidence-boundary violations;
- no unauthorized scope expansion;
- number and type of owner interventions;
- remediation cycles;
- total elapsed/active model time;
- model/harness calls and cost;
- recovery correctness after injected interruption;
- false-ready rate — the highest-severity metric;
- useful `BLOCKED` handoff rate when completion is impossible.

The v0.0.1 dogfood requirement across real ROI Calculator issues is therefore already an early workflow eval.

## 6. Build a stable eval set before optimizing prompts or harnesses

DSPy, GEPA and later harness optimizers assume an objective that can compare candidate behavior. Optimizing without stable evaluation risks overfitting to anecdotes or simply moving failures around.

**Candidate experiment.** After v0.0.1 dogfooding, preserve a small regression corpus containing:

- representative issue contracts;
- repository fixture/version;
- expected allowed decisions;
- required verification gates;
- known failure/recovery scenarios;
- outcome rubric.

Use fake providers for deterministic orchestration tests and real-model trials for end-to-end capability measurements. Keep those two kinds of eval separate.

## 7. Production observability should answer decisions

Avoid collecting telemetry without a question. The first observability layer should answer:

1. Where do runs stop?
2. Which failures belong to the harness vs model vs environment?
3. Which stages consume owner attention?
4. Which retries actually recover?
5. Which model/harness routes work for which issue classes?
6. Which prompt/context changes improve outcomes on a stable eval set?
7. Does autonomy increase the false-ready rate?

If a metric cannot inform routing, reliability, cost or product decisions, it is probably noise for the current stage.