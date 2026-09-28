# Harness Engineering Knowledge Base

_Status: research reference; not an architecture contract_

This directory captures research relevant to Dev Orchestrator from the DAIR.AI **Harness Engineering** collection and selected primary/adjacent sources. It is intended for developers and coding agents. It must not silently override current product or architecture contracts.

Read the canonical repository docs first: [`../PRODUCT.md`](../PRODUCT.md), [`../ARCHITECTURE.md`](../ARCHITECTURE.md), [`../BACKLOG.md`](../BACKLOG.md), and [`../../AGENTS.md`](../../AGENTS.md). If these notes conflict with those contracts, the contracts win until the owner explicitly changes them.

## Working definition

The collection uses **harness** broadly: everything between model weights and the outside world, including the loop, assembled context, tools, memory, sub-agents, feedback/evaluation and, in newer work, the code that assembles those pieces.

For Dev Orchestrator, preserve this separation:

```text
Dev Orchestrator control plane
  authority / policy / state / recovery / verification / publication
                    ↓
Coding harness / worker runtime
  model invocation / context / tools / repository work
                    ↓
Model / provider
```

Better harness performance does **not** imply moving workflow authority into the model or worker harness.

## Documents

1. [`01-foundations-and-agent-loops.md`](01-foundations-and-agent-loops.md) — tools, loops, feedback and external state.
2. [`02-context-state-and-memory.md`](02-context-state-and-memory.md) — context construction, memory, skills and durable handoffs.
3. [`03-verification-observability-and-evaluation.md`](03-verification-observability-and-evaluation.md) — objective verification, traces, failure attribution and evals.
4. [`04-multi-agent-and-self-improving-harnesses.md`](04-multi-agent-and-self-improving-harnesses.md) — sub-agents, coordination and harness optimization.
5. [`05-dev-orchestrator-implications.md`](05-dev-orchestrator-implications.md) — current alignment, gaps and candidate experiments.
6. [`06-third-party-skills-opencode-integration.md`](06-third-party-skills-opencode-integration.md) — Trail of Bits skills → OpenCode import gaps and Dev Orchestrator pilot direction (research note; v0.0.4 planned work, finish v0.0.1 first).
7. [`SOURCES.md`](SOURCES.md) — source map and suggested reading order.

## Confidence labels

- **Source-backed finding** — directly supported by a cited source.
- **Dev Orchestrator interpretation** — our mapping from research to this repository.
- **Candidate experiment** — worth testing; not an approved roadmap item or architecture requirement.

## Main conclusion

The current architecture already matches many strong harness-engineering principles: state and authority live outside the model, tools are bounded, deterministic evidence outranks model confidence, retries are finite, exact SHAs define evidence boundaries, and uncertainty can end in a safe human handoff.

The largest missing capability is not “more agents.” It is a structured **trace → evaluation → learning** loop. The system can recover one run safely today, but it does not yet retain enough normalized historical evidence to measure which prompt, model, context strategy, harness or workflow-policy changes actually improve real issue completion. That measurement layer should precede automated harness optimization.