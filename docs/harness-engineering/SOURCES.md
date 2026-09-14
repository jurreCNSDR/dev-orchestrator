# Sources

_Status: source map for the Harness Engineering knowledge base_

## Primary collection

- DAIR.AI Academy — **Harness Engineering**: https://academy.dair.ai/papers/collections/harness-engineering

The collection contains 21 papers/resources spanning the progression from bare prompting loops through tool use, feedback, memory, sub-agents, prompt optimization, self-modifying harnesses and long-horizon evaluation.

## Foundational prompting / reasoning

- Radford et al. (2019), **Language Models are Unsupervised Multitask Learners** — linked from the collection.
- Brown et al. (2020), **Language Models are Few-Shot Learners** — https://arxiv.org/abs/2005.14165
- Wei et al. (2022), **Chain-of-Thought Prompting Elicits Reasoning in Large Language Models** — https://arxiv.org/abs/2201.11903

## Tools, acting and execution feedback

- Nakano et al. (2021), **WebGPT: Browser-assisted question-answering with human feedback** — https://arxiv.org/abs/2112.09332
- Schick et al. (2023), **Toolformer: Language Models Can Teach Themselves to Use Tools** — https://arxiv.org/abs/2302.04761
- Yao et al. (2022), **ReAct: Synergizing Reasoning and Acting in Language Models** — https://arxiv.org/abs/2210.03629
- Yang et al. (2023), **InterCode: Standardizing and Benchmarking Interactive Coding with Execution Feedback** — https://arxiv.org/abs/2306.14898

## Feedback and learning from failures

- Madaan et al. (2023), **Self-Refine: Iterative Refinement with Self-Feedback** — https://arxiv.org/abs/2303.17651
- Shinn et al. (2023), **Reflexion: Language Agents with Verbal Reinforcement Learning** — https://arxiv.org/abs/2303.11366

## Multi-agent, skills and memory

- Talebirad & Nadiri (2023), **Multi-Agent Collaboration: Harnessing the Power of Intelligent LLM Agents** — https://arxiv.org/abs/2306.03314
- Wang et al. (2023), **Voyager: An Open-Ended Embodied Agent with Large Language Models** — https://arxiv.org/abs/2305.16291
- Packer et al. (2023), **MemGPT: Towards LLMs as Operating Systems** — https://arxiv.org/abs/2310.08560
- Zhang, Kraska & Khattab (2025), **Recursive Language Models** — linked from the collection.

## Harness/prompt optimization and self-improvement

- Khattab et al. (2023), **DSPy: Compiling Declarative Language Model Calls into Self-Improving Pipelines** — https://arxiv.org/abs/2310.03714
- Agrawal et al. (2025), **GEPA: Reflective Prompt Evolution Can Outperform Reinforcement Learning** — linked from the collection.
- Zhang et al. (2025), **Darwin Gödel Machine: Open-Ended Evolution of Self-Improving Agents** — linked from the collection.
- Lee et al. (2026), **Meta-Harness: End-to-End Optimization of Model Harnesses** — linked from the collection.
- Karten et al. (2026), **Continual Harness: Online Adaptation for Self-Improving Foundation Agents** — linked from the collection.
- **Harness-R1** — https://academy.dair.ai/papers/harness-r1

## 2026 systems

- **Prime Agent** — https://academy.dair.ai/papers/prime-agent-2608.23552
- **OpenJarvis: Personal AI, On Personal Devices** — linked from the Harness Engineering collection.
- **JIT-Agent: Scaling Harness Intelligence via Just-in-Time Harness Evolution** — https://academy.dair.ai/papers/jit-agent-a-model-that-writes-your-agent-harness-2608.25593

## Evaluation and failure attribution

- Kwa et al. (2025), **Measuring AI Ability to Complete Long Software Tasks** — linked from the collection.
- **Model or Harness** — https://academy.dair.ai/papers/model-or-harness

## Adjacent 2026 material consulted

These are not all part of the original 21-item collection, but they are directly relevant to production harness design and were used to sanity-check implications:

- DAIR.AI 2026 papers index — https://academy.dair.ai/papers?year=2026
- DAIR.AI week of May 31–Jun 7, 2026 — includes **State-Externalizing Harnesses** and **Do More Agents Help?**: https://academy.dair.ai/papers/week/2026-05-31-june-7
- DAIR.AI week of Apr 26–May 3, 2026 — includes **Agentic Harness Engineering**: https://academy.dair.ai/papers/week/2026-04-26-may-3
- DAIR.AI week of Jul 20–Jul 26, 2026 — includes **Harness Handbook** and long-horizon memory/skill work: https://academy.dair.ai/papers/week/2026-07-20-july-26
- DAIR.AI week of Aug 3–Aug 9, 2026 — includes **Model or Harness** and related harness diagnostics: https://academy.dair.ai/papers/week/2026-08-03-august-9

## Suggested reading order for Dev Orchestrator

If time is limited, read in this order:

1. Harness Engineering collection overview.
2. ReAct — basic agent loop shape.
3. InterCode — coding with execution feedback.
4. Reflexion — failure signal as reusable context.
5. MemGPT / State-Externalizing Harnesses — separate model context from durable state.
6. Recursive Language Models / Prime Agent — context as something to program and recurse over.
7. Model or Harness — actionable failure attribution.
8. Measuring AI Ability to Complete Long Software Tasks — system-level evaluation.
9. DSPy / GEPA — measured prompt optimization.
10. Meta-Harness / Continual Harness / Harness-R1 — only after the above, because these assume that traces, metrics and evaluation are already trustworthy.

## Citation policy for these docs

Where a statement is directly sourced, the relevant document links the source near the finding. Where the document says **Dev Orchestrator interpretation** or **Candidate experiment**, it is synthesis based on the cited material and current repository architecture rather than a claim made by the source itself.