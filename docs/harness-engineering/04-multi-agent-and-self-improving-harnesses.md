# Multi-Agent and Self-Improving Harnesses

_Status: research reference_

## 1. More agents are not automatically better

**Source-backed finding.** Multi-agent work shows that assigning roles and allowing agents to interact can improve some tasks, but newer studies also report diminishing returns and coordination overhead as agent count increases. The Harness Engineering collection treats sub-agents as an expanded action space, not as a universal default.

Sources: [Multi-Agent Collaboration](https://arxiv.org/abs/2306.03314), [Harness Engineering collection](https://academy.dair.ai/papers/collections/harness-engineering), [Do More Agents Help? summary](https://academy.dair.ai/papers/week/2026-05-31-june-7).

**Dev Orchestrator interpretation.** The current architecture should not be redesigned around a “team of agents.” The existing independent-review and security-review roles already capture the most defensible multi-agent pattern: separation of responsibilities where independence provides a measurable quality benefit.

Add another agent only when it has:

- a distinct information/authority boundary;
- a clear input/output contract;
- an objective reason not to use the same role sequentially;
- measurable benefit on a stable eval;
- bounded coordination cost.

## 2. Useful multi-agent patterns for this repo

### Independent reviewer

Already present. The implementer should not be the only judge of its own work.

### Adversarial/specialist reviewer

Already present for security when policy requires it. The value comes from a different objective, not simply another sample.

### Recursive investigator

**Source-backed finding.** Recursive Language Models and Prime Agent use subordinate calls over slices/subproblems so the parent does not need to ingest all source material directly.

**Possible use later.** A planning/research harness could delegate bounded repository investigations and receive structured evidence summaries. The parent remains responsible for the final plan.

### Parallel candidate exploration

Potentially useful for hard architecture/debugging problems, but only if candidates can be evaluated objectively. This is not justified for routine implementation work today.

## 3. Prompt optimization is safer than live self-modification—but still needs evals

**Source-backed finding.** DSPy treats prompts/pipelines as optimizable artifacts against examples/metrics. GEPA evolves prompts using reflective analysis of failed traces. These approaches replace manual prompt tweaking with measured search.

Sources: [DSPy](https://arxiv.org/abs/2310.03714), [GEPA via Harness Engineering collection](https://academy.dair.ai/papers/collections/harness-engineering).

**Dev Orchestrator interpretation.** This is relevant after the repo has:

1. stable trace capture;
2. a versioned prompt/context configuration;
3. a representative eval corpus;
4. a promotion gate.

A safe optimization loop would look like:

```text
production/dogfood traces
→ offline failure analysis
→ candidate prompt/context change
→ replay/regression eval
→ compare quality + owner attention + cost
→ owner reviews/promotes
```

Do not let a production run modify its own prompts and continue under the new behavior in the same authority context.

## 4. Harness-code optimization is substantially riskier

**Source-backed finding.** Darwin Gödel Machine, Meta-Harness, Continual Harness and Harness-R1 push adaptation beyond prompts into scaffolding/harness code. They demonstrate that a system can improve a fixed model by editing the surrounding machinery and validating variants empirically.

Sources: [Harness Engineering collection](https://academy.dair.ai/papers/collections/harness-engineering), [Harness-R1](https://academy.dair.ai/papers/harness-r1).

**Dev Orchestrator interpretation.** This research supports the long-term thesis that the harness can become a competitive asset, but it conflicts with the current safety boundary if interpreted literally. Dev Orchestrator explicitly requires owner approval for self-modification and authority expansion. Keep that invariant.

A future safe version should use a **propose → evaluate → approve → deploy next run** model:

```text
meta-agent proposes harness patch
→ patch runs only in isolated eval environment
→ stable regression suite + security tests
→ compare against current harness
→ human review
→ normal PR/merge process
→ new version may be used by later runs
```

Never:

```text
running orchestrator edits its own authority/runtime
→ immediately continues with new rules
```

## 5. Continual learning should first mean evidence accumulation

Research systems use “continual” to mean memories, skills, prompts, sub-agent specifications and sometimes weights evolving across trajectories.

For Dev Orchestrator the first useful form of continual learning is much simpler:

- retain normalized run outcomes;
- classify failures;
- correlate issue classes with model/harness performance;
- preserve successful context/prompt versions;
- identify repeated owner decisions or blockers;
- turn repeated patterns into proposed, reviewed improvements.

This provides compounding value without giving the system autonomous self-modification authority.

## 6. Self-improvement requires rollback and provenance

Any future learned harness artifact should answer:

```text
What changed?
Why was it proposed?
Which traces/evals motivated it?
Which eval set did it pass?
What metric improved or regressed?
Who approved it?
Which version is active?
How do we revert it?
```

That requirement follows directly from treating the orchestrator as production engineering infrastructure rather than an opaque agent experiment.

## 7. Multi-agent coordination and future parallel issue execution are separate problems

The planned v0.0.7 parallel-issue work concerns repository-level concurrency, dependency graphs, resource locks and merge ordering. That is different from multiple model agents collaborating inside one issue.

Do not conflate them:

- **multi-agent inside a task** = reasoning/execution topology;
- **multiple issues in parallel** = scheduling/state/concurrency problem.

The second requires deterministic repository coordination regardless of how many agents exist inside each worker.