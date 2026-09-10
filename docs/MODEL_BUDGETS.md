# Model Budgets

## Decision

The workflow routes each model-backed stage to a **budget class**, not directly to a provider/model.

This keeps workflow semantics stable while concrete model bindings can change independently. It is the intended bridge from today's Codex CLI harness to a future OpenCode harness where the same classes may map to OpenAI, Anthropic, Google, OpenRouter or local OpenAI-compatible models.

Deterministic work should not use a model at all.

## Durable budget classes

```text
economy
balanced
coding
premium
critical
```

The class describes how much intelligence/reasoning budget the workflow is allowed to spend. A harness decides how that class is implemented with models it actually supports.

## Current Codex-harness binding

The present system is built around Codex, so V1 uses a conservative model set that is appropriate for that harness:

| Budget class | Current Codex binding | Reasoning | Intended use |
| --- | --- | --- | --- |
| `economy` | `gpt-5.3-codex` | low | Low-judgement model-backed verification |
| `balanced` | `gpt-5.3-codex` | medium | Normal planning and independent review |
| `coding` | `gpt-5.3-codex` | high | Normal implementation and remediation |
| `premium` | `gpt-5.6-sol` | high | High-risk judgement/implementation/review |
| `critical` | `gpt-5.6-sol` | xhigh | High-risk adversarial security review and exceptional gates |

Using one coding-optimized model at different reasoning efforts for economy→coding keeps today's Codex setup simple and reliable. The budget classes still matter because reasoning effort changes compute/token usage, and premium work switches to the stronger general model.

OpenAI documents GPT-5.3-Codex as optimized for agentic coding with low/medium/high/xhigh reasoning. GPT-5.6 Sol is supported in current Codex releases and supports high/xhigh reasoning.

## Target OpenCode starting binding

When OpenCode is introduced, the first cost-optimized starting map should be:

| Budget class | Initial OpenCode candidate | Reasoning | Why |
| --- | --- | --- | --- |
| `economy` | GPT-5.6 Luna | low | Very cheap high-volume work |
| `balanced` | GPT-5.6 Terra | medium | Better cost/intelligence balance for planning/review |
| `coding` | GPT-5.3-Codex | high | Purpose-built coding default |
| `premium` | GPT-5.6 Sol | high | Complex/high-risk work |
| `critical` | GPT-5.6 Sol | xhigh | Maximum default review effort without automatically jumping to the most expensive catalog model |

This is a **starting binding to evaluate**, not a promise that those exact models remain optimal. OpenCode's provider/model catalog and local/custom-provider support means these can be swapped independently.

## Current price reference

Direct OpenAI API text-token pricing at the time of this decision (2026-09-10) is approximately:

| Model | Input / 1M | Output / 1M |
| --- | ---: | ---: |
| GPT-5.6 Luna | $0.20 | $1.20 |
| GPT-5.6 Terra | $2.00 | $12.00 |
| GPT-5.3-Codex | $1.75 | $14.00 |
| GPT-5.6 Sol | $4.00 | $20.00 |

Pricing is **not encoded in runtime routing**. Provider gateways, subscription-backed harnesses and future releases may price/limit the same capability differently.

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

The cheap classes are not selected merely because a task is short. They are selected where a reasoning error is comparatively inexpensive and concrete execution evidence constrains the answer.

## Risk escalation

Issue risk is parsed from the GitHub issue.

For a `high`-risk **normal implementation** issue:

- planning → `premium`
- implementation → `premium`
- remediation → `premium`
- independent review → `premium`
- migration verification → `premium`
- security review → `critical`

For a `high`-risk **research/decision** issue (`Normal implementation flow: No`):

- planning → `premium`
- post-decision ADR/docs/proof writing → stays `coding`
- remediation of those recording obligations → stays `coding`
- independent review → `premium`
- migration verification, if somehow explicitly required → `premium`
- security review → `critical`

The expensive judgement is spent before the owner decision and in independent/adversarial review. Once the owner has approved the decision, merely recording that accepted decision should not pay the premium tier again.

Browser/external-service verification does not automatically escalate solely because issue risk is high. Those stages primarily execute checks and report evidence; substantive correctness/security judgement is handled by the expensive review/remediation stages.

If `Owner decision first: Yes`, planning escalates to `premium` because its output directly shapes an owner decision.

## Why not use the flagship everywhere?

A large share of the loop should cost **zero model tokens**:

- backlog parsing
- dependency/open-PR checks
- environment/tool pre-flight
- Git operations
- baseline test/build commands
- state transitions
- issue/PR bookkeeping

For model-backed stages, spend where a bad judgement is expensive: high-risk planning, implementation, durable decisions and adversarial review.

## Why GPT-5.3-Codex for normal implementation?

Its current positioning is explicitly agentic coding. Normal implementation therefore gets a coding-specific model instead of automatically paying for a more expensive general reasoning model.

High-risk feature implementation escalates to Sol because mistakes involving security, durable data, billing or infrastructure have a higher expected cost than the incremental model spend.

## Why Sol xhigh rather than the most expensive available model for `critical`?

The policy is evidence-driven, not prestige-driven. A newer/more expensive flagship should replace the critical binding only after repository-specific evals show that it catches materially more consequential defects or makes better owner-decision recommendations at acceptable cost/latency.

## Evaluation rule for changing bindings

Do not change bindings based only on launch messaging or generic benchmarks.

Use representative workflow evals, including:

- correctly decide whether owner input is actually required
- implement a bounded issue without scope creep
- respect research/decision issues that explicitly defer production implementation
- find seeded authorization/data bugs in adversarial review
- distinguish BLOCKER/DEFECT from FOLLOW_UP
- execute browser/migration verification without inventing evidence
- maintain comparable or lower cost and latency

Prefer the cheapest binding that consistently clears the quality threshold for its role.

## OpenCode integration contract

The future `OpenCodeHarness` receives the same profile that the Codex harness receives today:

```ts
{
  budgetClass: "balanced",
  model: "...optional harness binding...",
  reasoningEffort: "medium"
}
```

The adapter maps that profile to an available OpenCode `provider/model` and supported model variant/reasoning setting.

OpenCode supports provider-qualified model IDs, per-run/per-agent model selection, many cloud providers, Ollama, llama.cpp and custom OpenAI-compatible endpoints. Workflow states and issue metadata therefore do not need provider knowledge.

References:

- https://opencode.ai/docs/models
- https://opencode.ai/docs/providers

## Cross-model independence

The first useful OpenCode multi-provider experiment should be **independent review**, not model roulette on every stage.

For example:

```text
implementation → validated coding model
independent review → different strong model family
security review → strongest validated security/reasoning binding
```

A different model family may reduce correlated mistakes, but it should only become the default if the review eval corpus shows a real gain.

## Local models

Local inference should enter through a budget binding, not through a second workflow path.

Good first candidates are economy/low-risk roles whose outputs are tightly constrained by deterministic evidence. Do not promote a local model into high-risk implementation or security review until it passes the same repository-specific evals as the cloud binding.

The long-term architecture stays:

```text
issue workflow requirements
        ↓
workflow role + risk
        ↓
model budget class
        ↓
harness-specific binding
        ↓
OpenCode provider/model
        ↓
cloud OR local inference
```
