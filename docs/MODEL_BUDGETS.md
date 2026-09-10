# Model Budgets

## Decision

The workflow routes each model-backed stage to a **budget class**, not directly to a provider/model.

This keeps workflow semantics stable while concrete model bindings can change independently. It is also the intended foundation for an OpenCode harness, where each class may later map to OpenAI, Anthropic, Google, OpenRouter or local OpenAI-compatible models.

Deterministic work should not use a model at all.

## Current budget classes

As of 2026-09-10 the default Codex binding is:

| Budget class | Current binding | Reasoning | Intended use |
| --- | --- | --- | --- |
| `economy` | `gpt-5.6-luna` | low | High-volume, low-judgement verification tasks |
| `balanced` | `gpt-5.6-terra` | medium | Planning/review where good judgement matters but premium reasoning is unnecessary |
| `coding` | `gpt-5.3-codex` | high | Normal implementation and remediation |
| `premium` | `gpt-5.6-sol` | high | High-risk planning/implementation/review and security-sensitive work |
| `critical` | `gpt-5.6-sol` | xhigh | High-risk adversarial security review / exceptional judgement gates |

These names are durable policy concepts. The concrete bindings are defaults, not durable product contracts.

## Why these defaults

OpenAI currently positions:

- GPT-5.6 Luna for cost-sensitive, high-volume workloads.
- GPT-5.6 Terra as the intelligence/cost balance tier.
- GPT-5.3-Codex as a model optimized for agentic coding tasks.
- GPT-5.6 Sol as the flagship model for complex professional work.

Current direct API text-token pricing at the time of this decision is approximately:

| Model | Input / 1M | Output / 1M |
| --- | ---: | ---: |
| GPT-5.6 Luna | $0.20 | $1.20 |
| GPT-5.6 Terra | $2.00 | $12.00 |
| GPT-5.3-Codex | $1.75 | $14.00 |
| GPT-5.6 Sol | $4.00 | $20.00 |

Pricing is deliberately **not encoded in runtime routing** because provider gateways and future model releases may price the same capability differently.

Sources:

- https://developers.openai.com/api/docs/models/gpt-5.6-luna
- https://developers.openai.com/api/docs/models/gpt-5.6-terra
- https://developers.openai.com/api/docs/models/gpt-5.3-codex
- https://developers.openai.com/api/docs/models/gpt-5.6-sol

## Default role routing

| Workflow role | Budget |
| --- | --- |
| planning | `balanced` |
| implementation | `coding` |
| remediation | `coding` |
| independent review | `balanced` |
| security review | `premium` |
| browser verification | `economy` |
| migration verification | `balanced` |
| external-service verification | `economy` |

The cheap classes are not used simply because a task is short. They are used where a reasoning mistake is comparatively inexpensive and deterministic evidence can catch failure.

## Risk escalation

Issue risk is parsed from the GitHub issue.

For `high` risk issues:

- planning → `premium`
- implementation → `premium`
- remediation → `premium`
- independent review → `premium`
- migration verification → `premium`
- security review → `critical`

Browser/external-service verification does not automatically escalate solely because issue risk is high. Those stages should primarily execute and report concrete checks; if the verification itself reveals a substantive security/correctness issue, the dedicated review/remediation path handles the expensive reasoning.

If `Owner decision first: Yes`, planning escalates to `premium` because the output directly shapes a durable owner decision.

## Why not use the flagship everywhere?

Doing so would erase one of the main economic advantages of orchestration.

A large share of the loop is deterministic or execution-heavy rather than judgement-heavy:

- backlog parsing
- issue/dependency checks
- Git operations
- baseline test/build commands
- state transitions
- PR bookkeeping

Those use **no model**.

For model-backed stages, the cost policy spends on the places where a bad judgement is expensive: high-risk planning, implementation, architecture/security decisions and adversarial review.

## Why GPT-5.3-Codex for normal implementation?

Its current positioning is explicitly agentic coding, and its pricing is materially below Sol on input while remaining optimized for this workload. Normal implementation therefore gets a coding-specific model rather than a more expensive general reasoning model by default.

High-risk implementation escalates to Sol because security/data/billing/infrastructure mistakes have a higher expected cost than the model-price difference.

## Why Sol xhigh rather than the most expensive available model for `critical`?

The purpose of the budget policy is evidence-driven allocation, not prestige routing. `critical` means spend more reasoning effort on a strong model; it does not mean automatically select the most expensive model in the catalog.

A future model should replace the critical binding only after repository-specific evals show a meaningful improvement on adversarial review or difficult decision tasks.

## Evaluation rule for changing bindings

Do not change a binding because a benchmark, launch post or model ranking says a newer model is better.

Use representative workflow evals, for example:

- correctly identify whether an owner decision is truly required
- implement a bounded issue without scope creep
- find seeded authorization/data bugs in an adversarial review
- distinguish BLOCKER/DEFECT from FOLLOW_UP
- complete browser/migration verification without inventing evidence
- maintain comparable or lower cost/latency

Prefer the cheapest binding that consistently clears the quality threshold for its role.

## OpenCode integration contract

The future OpenCode adapter should receive the same `ModelInvocationProfile` produced today:

```ts
{
  budgetClass: "balanced",
  model: "...optional binding...",
  reasoningEffort: "medium"
}
```

The adapter then maps it to an OpenCode `provider/model` plus an available model variant/reasoning configuration.

OpenCode already supports per-run/per-agent model selection, provider-qualified model IDs, many cloud providers, Ollama/llama.cpp/local models and custom OpenAI-compatible providers. Therefore no workflow state or issue metadata should need to change when OpenCode is added.

References:

- https://opencode.ai/docs/models
- https://opencode.ai/docs/providers

Example future bindings could be:

```yaml
modelPolicy:
  budgets:
    economy:
      model: local/qwen-coder-small
    balanced:
      model: anthropic/strong-review-model
    coding:
      model: openai/coding-model
    premium:
      model: openai/reasoning-model
```

Those are configuration choices, not assumptions embedded into the workflow engine.

## Cross-model independence

Once OpenCode is available, the first useful multi-provider experiment is **independent review**, not model roulette on every stage.

For example:

```text
implementation → OpenAI coding model
independent review → different strong model family
security review → strongest validated security/reasoning binding
```

This may reduce correlated errors while keeping the workflow deterministic. It should be evaluated against the same review corpus before becoming the default.

## Local models

Local inference should enter through a provider binding, not through a new workflow path.

Good early candidates are low-risk/economy roles where deterministic checks strongly constrain the result. Local models should not be promoted into high-risk implementation/security roles until they pass the same repository-specific evals as the cloud bindings.

The long-term architecture remains:

```text
issue workflow requirements
        ↓
workflow role + risk
        ↓
model budget class
        ↓
harness binding
        ↓
OpenCode provider/model
        ↓
cloud OR local inference
```
