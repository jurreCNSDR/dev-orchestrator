# Context, State and Memory

_Status: research reference_

## 1. Context is an engineered input, not a transcript dump

**Source-backed finding.** Few-shot prompting established that what is placed in context materially changes model behavior. Later work such as MemGPT, Recursive Language Models, Prime Agent and state-externalizing harnesses treats context as a managed resource rather than an append-only conversation.

Sources: [Harness Engineering collection](https://academy.dair.ai/papers/collections/harness-engineering), [MemGPT](https://arxiv.org/abs/2310.08560), [Recursive Language Models](https://academy.dair.ai/papers/collections/harness-engineering), [Prime Agent](https://academy.dair.ai/papers/prime-agent-2608.23552), [State-Externalizing Harnesses / Harness-1 summary](https://academy.dair.ai/papers/week/2026-05-31-june-7).

**Dev Orchestrator interpretation.** Prompt assembly should eventually become an explicit subsystem with inputs and budgets, not string interpolation that grows until the model's context window becomes the constraint.

A useful future conceptual interface is:

```text
ContextCompiler(stage, runState, repoEvidence, budget)
  -> bounded context package
```

This is a seam, not a v0.0.1 requirement.

## 2. Separate durable truth, operational state and model working context

The current architecture already distinguishes:

1. **Durable repository truth** — issue, product/architecture docs, tests and accepted decisions.
2. **Operational run state** — state machine, SHAs, retries, findings and owner decisions.
3. **Ephemeral model context** — the prompt and repository material seen for one invocation.

That separation is important. MemGPT-like systems show the value of managed memory, while state-externalizing harness work argues that recoverable bookkeeping should be held outside the policy/model.

**Dev Orchestrator interpretation.** Do not turn local run state into “memory” that the model is free to edit. State remains orchestrator-owned. If future memory/skills are added, they should be a separate, typed source with provenance and explicit write policy.

## 3. Structured handoffs are preferable to replaying conversations

**Source-backed finding.** Long-horizon systems increasingly persist compact task state, histories or reusable abstractions rather than replaying the entire interaction transcript. Prime Agent emphasizes persistence across trajectories. Recursive Language Models show that large contexts can be processed recursively rather than stuffed into one call.

**Dev Orchestrator interpretation.** The planned v0.0.3 structured cross-session handoff is strongly supported. A handoff should contain facts, not prose history:

```text
goal
issue/policy
current stage
accepted owner decisions
relevant repository/docs pointers
changed files + exact SHAs
verification/review evidence
failed attempts + classified causes
remaining problem
budget/authority still available
```

This is better than passing raw model conversations between providers because it is smaller, auditable and provider-neutral.

## 4. Skills are executable memory, but they introduce supply-chain risk

**Source-backed finding.** Voyager demonstrates a verified skill library: successful behavior can be packaged and retrieved later. Newer work extends the idea into evolving skill/memory systems. However, 2026 work on self-evolving coding agents also shows that shared skill libraries can propagate malicious or contaminated patterns even when the original malicious skill is not directly executed.

Sources: [Voyager](https://arxiv.org/abs/2305.16291), [Harness Engineering collection](https://academy.dair.ai/papers/collections/harness-engineering), [2026 papers index including EVOMAL](https://academy.dair.ai/papers?year=2026).

**Dev Orchestrator interpretation.** A future skill library should not be treated like benign notes. Skills are code/policy-like artifacts and should have:

- provenance;
- versioning;
- review/validation before promotion;
- repository or owner scope;
- revocation;
- no ability to silently expand authority;
- clear distinction between suggested recipe and executable trusted tool.

Do not add an autonomous self-writing skill library before trace/eval infrastructure exists.

## 5. Retrieval should follow task state

Long-horizon memory systems fail when they retrieve vaguely similar history instead of information relevant to the current state. Recent work increasingly anchors retrieval to explicit working state and task progress.

**Dev Orchestrator interpretation.** If context retrieval is added, keys should be grounded in structured workflow facts such as:

- stage/role;
- changed area;
- issue type/risk;
- repository path/component;
- failure category;
- verification kind.

Avoid generic semantic retrieval over all previous transcripts as the primary mechanism.

## 6. Context pressure should become an observable event

The current backlog already anticipates session-health events such as context pressure and structured handoffs. Harness research reinforces that context exhaustion is an orchestration concern, not just a model error.

A future runtime should be able to record:

```text
context_input_estimate
context_limit
compaction_or_handoff_trigger
material omitted
handoff target
result after handoff
```

This makes context strategy measurable.

## 7. Recommended principle

> Persist facts and validated artifacts; reconstruct prompts from them.

That principle keeps context replaceable while preserving durable state and makes future provider/harness switching much safer.