# Model Budgets

## Decision

The workflow routes each model-backed stage to a **budget class**, not directly to a provider/model.

The policy is deliberately vendor-neutral. OpenAI, Anthropic, DeepSeek, Qwen, Kimi, MiniMax, GLM and local/open-weight models may compete for a budget class. The workflow should prefer the **cheapest model that consistently clears the quality threshold for that role**.

Deterministic work should not use a model at all.

## Durable budget classes

```text
economy
balanced
coding
premium
critical
```

The class describes the quality/reasoning budget the workflow is allowed to spend. A harness/provider adapter maps the class to a concrete model it actually supports.

## Current Codex-harness binding

The current implementation is built around Codex, so V1 begins with a conservative known-good binding:

| Budget class | Current binding | Reasoning | Intended use |
| --- | --- | --- | --- |
| `economy` | `gpt-5.3-codex` | low | Low-judgement model-backed verification |
| `balanced` | `gpt-5.3-codex` | medium | Normal planning and independent review |
| `coding` | `gpt-5.3-codex` | high | Normal implementation and remediation |
| `premium` | `gpt-5.6-sol` | high | High-risk judgement/implementation/review |
| `critical` | `gpt-5.6-sol` | xhigh | High-risk adversarial security review and exceptional gates |

This is a bootstrap configuration, **not a preferred-vendor policy**.

## Cross-provider candidates

The most interesting near-term cost challengers are currently Chinese/open-weight model families.

### DeepSeek

DeepSeek V4 Flash and V4 Pro are particularly interesting for this project because the provider explicitly targets agent workflows, supports tool calling and structured output, exposes OpenAI Responses and Anthropic-compatible APIs, and documents Codex integration.

Current published API pricing uses peak/off-peak rates. At the time of this decision, DeepSeek V4 Flash is approximately $0.22/$0.44 per 1M uncached input tokens and $0.66/$1.32 per 1M output tokens off-peak/peak. V4 Pro is approximately $0.66/$1.32 input and $1.98/$3.96 output off-peak/peak.

This makes DeepSeek especially interesting for overnight operation because its off-peak schedule can align naturally with unattended runs.

Sources:

- https://api-docs.deepseek.com/quick_start/pricing/
- https://api-docs.deepseek.com/updates/

### Qwen

Qwen3-Coder-Next is another strong coding candidate. Alibaba Cloud currently lists international pricing starting around $0.30 per 1M input and $1.50 per 1M output for requests up to 32K input tokens, with higher tiers for larger contexts. Context-cache hits can reduce repeated-codebase input cost further.

This makes it a natural candidate for `economy`, `balanced` and possibly `coding` after evaluation.

Sources:

- https://www.alibabacloud.com/help/en/model-studio/model-pricing
- https://www.alibabacloud.com/help/en/model-studio/qwen-coder

### Kimi

Kimi K2.5 and Kimi's coding-specific endpoint are worth evaluating for implementation/review work. Moonshot describes K2.5 as optimized for sophisticated agents, visual reasoning and professional coding tools, and offers a dedicated coding endpoint for third-party coding agents.

Do not hard-code a Kimi price assumption into policy. Evaluate the current API or coding-plan economics when running the benchmark corpus.

References:

- https://forum.moonshot.ai/t/kimi-k2-5-api-is-now-available/218
- https://www.kimi.com/code/docs/en/third-party-tools/other-coding-agents.html

### MiniMax

MiniMax is also relevant for high-volume agentic coding. Its current coding/token plans explicitly support third-party coding tools and very large monthly token allowances. Treat the subscription economics separately from per-token API pricing when benchmarking cost.

Reference:

- https://platform.minimax.io/subscribe

### GLM

Current GLM models are worth including in the eval set for coding/reasoning/agent tasks. Because model names, plans and gateway pricing move quickly, select the concrete GLM version/provider at evaluation time rather than encoding a durable default today.

Reference:

- https://z.ai/model-api

## Candidate starting map

This is the **evaluation shortlist**, not the production binding:

| Budget class | Models worth benchmarking first |
| --- | --- |
| `economy` | DeepSeek V4 Flash, Qwen3-Coder-Next, cheap/local coder, GPT-5.6 Luna |
| `balanced` | DeepSeek V4 Pro/Flash, Qwen3-Coder-Next, Kimi, GLM, GPT-5.6 Terra |
| `coding` | Qwen3-Coder-Next, DeepSeek V4 Pro, Kimi coding model, MiniMax coding model, GPT-5.3-Codex |
| `premium` | strongest validated DeepSeek/Qwen/Kimi/GLM/Claude/OpenAI candidate |
| `critical` | strongest validated cross-family reviewer; do not optimize primarily for price |

The point of the budget classes is to allow these candidates to change without touching workflow semantics.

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

Cheap classes are not selected merely because a task is short. They are selected where a reasoning error is comparatively inexpensive and concrete execution evidence constrains the answer.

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
- remediation of recording obligations → stays `coding`
- independent review → `premium`
- security review → `critical`

The expensive judgement is spent before the owner decision and in independent/adversarial review. Once the owner has approved a decision, merely recording it should not pay the premium tier again.

Browser/external-service verification does not automatically escalate solely because issue risk is high. Those stages primarily execute checks and report evidence; substantive correctness/security judgement is handled by review/remediation.

If `Owner decision first: Yes`, planning escalates to `premium` because its output directly shapes an owner decision.

## Overnight cost policy

Once the runner becomes an always-on worker, cost should also consider **when** a provider is used.

For providers with explicit off-peak pricing, the scheduler may prefer cheap unattended work during those windows. This is a scheduling optimization, not a reason to weaken quality gates.

Example:

```text
daytime interactive work
  → low latency / preferred interactive model

overnight backlog work
  → cheapest validated provider, including off-peak rates or local inference

critical review
  → strongest validated reviewer regardless of time
```

## Why not use one flagship everywhere?

A large share of the loop should cost **zero model tokens**:

- backlog parsing
- dependency/open-PR checks
- environment/tool pre-flight
- Git operations
- baseline test/build commands
- state transitions
- issue/PR bookkeeping

For model-backed stages, spend where a bad judgement is expensive: high-risk planning, implementation, durable decisions and adversarial review.

## Evaluation rule for changing bindings

Do not change bindings based only on launch messaging, nationality, benchmark rank or token price.

Use representative workflow evals:

- decide correctly whether owner input is required
- implement a bounded issue without scope creep
- respect research/decision issues that defer production implementation
- find seeded authorization/data bugs in adversarial review
- distinguish BLOCKER/DEFECT from FOLLOW_UP
- execute browser/migration verification without inventing evidence
- tool-call reliability over long agent runs
- structured-output reliability
- latency and retry/error rate
- effective cost including cache behavior and subscription/off-peak economics

Prefer the cheapest binding that consistently clears the quality threshold for its role.

## Data and provider boundary

Cheap remote inference is not equivalent to local inference.

Before sending proprietary repository contents to a provider, evaluate its current terms, data retention/training controls, account security and relevant data-residency requirements. Secrets and production credentials must remain outside model context regardless of provider.

For especially sensitive workloads, a validated local model may be preferable even if a remote API is cheaper.

## Harness integration contract

Every harness receives the same logical profile:

```ts
{
  budgetClass: "balanced",
  model: "...optional harness binding...",
  reasoningEffort: "medium"
}
```

The harness maps that profile into whatever provider/model mechanism it supports.

This means Codex, Claude Code and OpenCode integrations can coexist without creating separate workflow engines.

## OpenCode

OpenCode is especially attractive as the eventual multi-provider execution layer because it supports provider-qualified model IDs, many providers, custom OpenAI-compatible endpoints and local runtimes.

References:

- https://opencode.ai/docs/models
- https://opencode.ai/docs/providers

The first useful multi-provider experiment should be **cross-model independent review**, not random model switching on every stage:

```text
implementation → validated coding model A
independent review → different strong model family B
security review → strongest validated security/reasoning binding
```

Different model families may reduce correlated mistakes, but that should be measured against the review corpus.

## Local models

Local inference enters through a budget binding, not through a second workflow path.

Good first candidates are economy and low-risk balanced roles whose outputs are tightly constrained by deterministic evidence. A local model should not move into high-risk implementation/security review until it passes the same workflow evals as remote alternatives.

The long-term architecture stays:

```text
issue workflow requirements
        ↓
workflow role + risk
        ↓
model budget class
        ↓
harness/provider binding
        ↓
cloud Chinese/Western model OR local inference
```
