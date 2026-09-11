# Product Vision

## Purpose

`dev-orchestrator` is a repository-driven development control plane for turning approved engineering work into verified pull requests across interchangeable coding harnesses, models and providers.

It exists because capable coding agents still require too much human orchestration. The owner currently has to choose an issue, construct a good prompt, start the right coding tool, watch context and usage limits, switch providers when a quota is exhausted, notice when a session is stuck, review the result, run verification, request fixes and decide whether the work is actually safe to merge.

The intended product removes that repetitive coordination layer without removing human authority over product direction and consequential decisions.

The immediate goal is personal use: make our own SaaS development workflow materially more autonomous and reliable. The project may later be released as open source and may eventually support a commercial managed/team layer, but product decisions should first optimize for a genuinely useful internal system.

---

## North-star outcome

The desired operating model is:

```text
customer feedback / product work / roadmap
                ↓
        owner creates rough tickets
                ↓
       dev-orchestrator refines them
                ↓
        owner approves backlog changes
                ↓
         execution-ready backlog
                ↓
       dev-orchestrator works through it
                ↓
     verified PRs / bounded escalations
                ↓
     owner focuses on product decisions
```

The owner should spend time on:

- understanding customers;
- deciding what to build;
- creating and prioritizing roadmap items;
- resolving genuinely consequential product, architecture, security or business decisions;
- inspecting important diffs and outcomes;
- approving authority expansion;
- merging or supervising work that has not yet earned auto-merge authority.

The orchestrator should absorb the repetitive engineering execution loop in between.

A concise description is:

> **Turn an engineering backlog into verified PRs through a model-agnostic software factory, so the human can focus on product rather than babysitting coding agents.**

---

## Primary failure philosophy

The most damaging failure is not that a run is slow, expensive or asks an unnecessary question.

The most damaging failure is:

> **The system confidently completes work that is wrong.**

Therefore the default invariant is:

> **When uncertain, do less and ask.**

The product should tolerate false-positive escalations early and reduce them gradually as evidence improves. It should never optimize completion rate by silently lowering the verification or decision threshold.

The optimization order is:

1. **Quality floor** — never trade correctness or safety below configured thresholds.
2. **Owner attention** — minimize unnecessary human intervention.
3. **Cost** — use the cheapest approved route that clears the quality threshold.
4. **Throughput** — maximize completed work within those constraints.

---

## Core product thesis

Coding models are increasingly commoditized. The durable product is not the model.

`dev-orchestrator` should treat models and providers as replaceable workers while owning the engineering process around them.

The orchestrator decides:

- what work is eligible to start;
- whether a ticket is sufficiently specified;
- what repository policy applies;
- what risk level the work carries;
- which workflow gates are required;
- which model class or harness should execute each role;
- what fallback route is allowed;
- whether the session is healthy enough to continue;
- when context should be compacted or handed off;
- what budget may be spent;
- what deterministic verification must run;
- when independent review is required;
- which findings may be remediated automatically;
- when work must stop rather than guess;
- what exact commit was reviewed and verified;
- whether the work may be presented for merge or, eventually, auto-merged.

The coding harness remains responsible for the final coding work: understanding the codebase, editing files, running tools and solving implementation problems.

`dev-orchestrator` should remain a **workflow, routing, verification and control-plane product**, not another general-purpose coding agent.

---

## Product boundary

### Dev Orchestrator owns

- work intake from supported project-management systems;
- ticket readiness and refinement;
- repository policy compilation;
- risk classification;
- workflow-state persistence;
- harness/model-role routing;
- provider fallback;
- usage-limit handling;
- rate-limit handling;
- context/session-health monitoring;
- hard budget enforcement;
- checkpoints and recovery;
- deterministic verification;
- independent review routing;
- bounded remediation;
- CI follow-up;
- review-comment follow-up;
- merge authority policy;
- audit/evidence summaries;
- human escalation.

### Coding harness owns

- detailed repository understanding;
- implementation planning within the approved scope;
- code edits;
- tool execution;
- debugging;
- implementation-specific reasoning.

Examples include Codex, Claude Code and OpenCode. Direct model/API execution may be supported later where useful, including through OpenRouter-compatible interfaces, but should not blur the workflow boundary.

### Project-management system owns

- backlog;
- roadmap;
- issue/ticket identity;
- human-visible work state.

GitHub Issues is the first supported source. Linear, Notion or other systems may be added later.

### Human owner owns

- roadmap changes;
- backlog priority changes unless explicitly delegated;
- ambiguous product decisions;
- material scope changes;
- authority expansion;
- self-modification approval;
- high-risk exceptions;
- final merge authority until a repository has explicitly enabled a narrower auto-merge policy.

The orchestrator may **propose** roadmap/backlog changes. It must not silently make them.

---

## Primary user

The initial user is ourselves: a solo founder using AI-assisted development across SaaS repositories.

The workflow assumes the user:

- works from a repository-backed roadmap/backlog;
- creates rough issues from product work, customer feedback and support signals;
- wants the system to refine those issues before implementation;
- already uses one or more coding agents;
- dislikes babysitting runs, provider limits and prompt construction;
- wants the freedom to switch between cloud, Chinese/open-weight and local models;
- cares more about verified correctness than impressive autonomy;
- wants to supervise from a terminal during active work and detach while work continues;
- may later answer decisions from GitHub, Slack, Discord, Telegram or another integration.

If released publicly, likely early users include:

- solo technical founders;
- AI-native developers;
- very small engineering teams;
- agencies or teams running several repositories;
- users with always-on local hardware who want autonomous overnight work.

Do not prematurely narrow the product to one of these external segments before internal use proves the workflow.

---

## Repository-authoritative configuration

The repository is the authoritative policy source.

A GUI should not become a second hidden source of truth.

Configuration should eventually exist at three levels:

```text
global / machine
      ↓
repository
      ↓
issue / ticket
```

### Global / machine

Examples:

- available harnesses;
- provider endpoints;
- credentials or provider integrations;
- global spend ceilings;
- machine/worker capabilities;
- notification integrations.

### Repository

Examples:

- verification commands;
- risk rules;
- model classes;
- role routing;
- approved fallbacks;
- auto-merge allowlist;
- never-auto-merge categories;
- relevant source-of-truth documents;
- repository-specific agent instructions.

### Issue / ticket

Only issue-specific or exceptional requirements should be repeated here.

Examples:

- special acceptance criteria;
- explicit dependencies;
- owner decisions;
- a non-default risk classification;
- migration/provider/browser verification requirements;
- a temporary override that is allowed by repository policy.

This avoids wasting tokens by restating the entire engineering policy in every ticket.

The CLI should be able to display the compiled **effective policy** for any issue, for example:

```text
Effective workflow for #42

Risk                     HIGH
Implementation           required
Lint                      required       [repo default]
Tests                     required       [repo default]
E2E                       required       [repo default]
Independent review        required       [risk rule]
Security review           required       [auth rule]
Playwright                required       [UI detected]
Auto-merge                prohibited     [high-risk rule]
```

---

## Ticket refinement

A rough issue should not be sent directly to a coding agent when important context is missing.

The intended refinement flow is:

```text
rough ticket
    ↓
inspect repository + relevant docs + related code/issues
    ↓
propose an implementation-ready rewrite
    ↓
identify only the unresolved owner questions
    ↓
conversation with owner
    ↓
show final issue diff
    ↓
owner approves update
```

The orchestrator should inspect the repository **before** asking questions so that questions are informed rather than generic.

Example CLI direction:

```text
dev-orchestrator refine 42
```

A refined issue should be capable of containing:

- problem/context;
- desired outcome;
- scope;
- non-goals where useful;
- acceptance criteria;
- dependencies;
- proposed risk;
- required verification;
- owner decisions;
- suggested backlog placement where relevant.

If planning reveals prerequisite work, the orchestrator should **propose splitting the issue** rather than silently expanding scope.

If it identifies useful follow-up work during review or implementation, it should proactively propose a complete follow-up issue and ask for approval before adding it to the backlog.

---

## Human-owned roadmap boundary

The orchestrator may inspect customer feedback, review findings, CI failures and implementation discoveries.

It may propose:

- a new issue;
- a ticket rewrite;
- a dependency;
- a split;
- a backlog position;
- a follow-up task.

It must not autonomously decide that a new product feature belongs on the roadmap.

Longer-term issue generation from support or monitoring signals may be useful, but creation/prioritization should remain explicitly owner-approved unless a future authority policy deliberately delegates a narrow class of work.

---

## CLI-first product surface

The product should remain fundamentally CLI + integrations rather than growing into a dedicated web application by default.

Representative commands may eventually include:

```text
dev-orchestrator refine 42
dev-orchestrator plan 42
dev-orchestrator run 42
dev-orchestrator review 42
dev-orchestrator resume 42
dev-orchestrator run --backlog
dev-orchestrator status
dev-orchestrator attach
dev-orchestrator stop
```

During active use, the terminal should make the workflow observable:

```text
ROI Calculator — issue #42

✓ PREFLIGHT
✓ REFINEMENT
✓ PLANNING          strong-reasoner
● IMPLEMENTING      strong-coder
  context           42%
  elapsed           18m
  spend             €0.37
  provider          healthy
○ VERIFYING
○ REVIEWING
○ READY
```

The CLI is a control surface, not the lifecycle owner.

The underlying process should eventually be able to detach and continue in the background:

```text
dev-orchestrator run --backlog
# detach
# machine keeps working

dev-orchestrator attach
```

The display may be turned off or the terminal closed without terminating the orchestration service.

---

## Integrations rather than dashboard-first UI

GitHub is the initial work and mobile-control surface.

Later integrations may include:

- Linear / other ticket systems;
- Slack;
- Discord;
- Telegram;
- coding-harness native plugins/commands.

Messaging integrations should primarily support:

- run notifications;
- owner-decision prompts;
- proposed follow-up issue approval;
- blocked-run handoffs;
- summary reports;
- safe stop/resume controls.

A dedicated web dashboard should only be built if CLI + repository + integrations become a real constraint.

---

## Model-as-commodity principle

Models should be treated as commodities rather than product dependencies.

Workflow semantics should not depend on one provider.

The system should support two routing modes:

1. **Explicit pinning** — a project may assign a specific approved model/provider to a role.
2. **Capability classes** — a project may define a class containing approved primary/fallback workers.

Example direction:

```yaml
modelClasses:
  economy:
    models:
      - qwen-coder
      - deepseek-coder
    fallback:
      - codex

  strong-coder:
    models:
      - codex
      - claude
    fallback:
      - qwen-coder

  critical-review:
    models:
      - claude
      - strong-openai-reviewer

roles:
  planning: strong-reasoner
  implementation: strong-coder
  review: critical-review
```

Concrete model names will change. The class and role semantics should remain durable.

Model classes should be **project-defined**, because model quality is often repository-specific.

---

## Routing responsibility

Even if OpenCode or another harness offers its own provider routing, the orchestrator should retain workflow-level routing authority.

Routing may depend on:

- workflow role;
- issue risk;
- approved model class;
- provider health;
- provider/model availability;
- usage/quota exhaustion;
- rate limits;
- context capacity;
- session health;
- configured cost ceiling;
- allowed fallback chain;
- future repo-specific performance evidence.

The harness may execute the chosen model. The orchestrator decides which route is permitted.

---

## Provider failure and fallback

Provider/model switching should normally follow pre-authorized routing rather than waking the owner for routine quota failures.

Examples of orchestrator-level events:

- usage limit reached;
- API rate limit reached;
- provider unavailable;
- context approaching limit;
- session running too long;
- model repeatedly producing the same failed approach;
- worker process lost;
- budget threshold reached.

A configured fallback may continue automatically.

If no approved fallback remains, or the fallback would violate budget/risk policy, the run should stop cleanly and request owner input.

---

## Context and session health

The orchestrator should not depend on one giant agent conversation.

It should manage bounded sessions and be able to transition between workers using structured state.

A provider/model handoff should prefer a compact machine-generated packet over replaying an entire transcript:

```text
GOAL
Acceptance criteria

CURRENT STATE
What exists now

DECISIONS
Relevant approved decisions

CHANGES
Files / commits modified

VERIFICATION
What passed / failed

ATTEMPTS
Important approaches already tried

OPEN PROBLEM
What still needs solving
```

This improves portability, context efficiency and recoverability.

Raw transcripts may be retained for debugging/audit where useful, but they should not become the primary state representation.

---

## Hard budget enforcement

Budgets must be configurable and strongly enforced.

Possible levels include:

- per run;
- per issue;
- per overnight queue;
- per day/month;
- per role/model class.

A budget ceiling is an authority boundary, not merely telemetry.

Example:

```text
Budget remaining: €0.41
Estimated approved next route: €0.73

BLOCKED_BY_BUDGET
Owner override required.
```

The orchestrator must not silently exceed configured limits because a stronger model would probably finish the task.

---

## Risk classification

Risk should combine deterministic inference with explicit owner/project policy.

The system may infer risk from indicators such as:

- authentication/authorization;
- billing/payments;
- database migrations;
- destructive data operations;
- security boundaries;
- infrastructure/deployment;
- secrets/credentials;
- external providers;
- permission/role changes;
- unusually broad code changes.

The orchestrator should propose a risk classification and explain why.

Repository policy may raise or constrain that classification.

The owner may override it where policy permits.

The system should never silently lower a risk classification merely to unlock a more permissive workflow.

---

## Authority ladder

Autonomy should be an explicit authority ladder rather than a single on/off switch.

A conceptual progression is:

### Level 0 — Observe

- inspect/refine/plan;
- no code changes.

### Level 1 — Implement

- may edit code in isolated branch/worktree;
- owner still directs merge workflow.

### Level 2 — Pull request

- may implement, verify, review and open/update PRs;
- owner merges.

### Level 3 — Low-risk auto-merge

- only explicitly allowed low-risk classes;
- all configured checks pass;
- independent review passes where required;
- orchestrator itself retains a veto when evidence is insufficient.

### Future levels

Potentially broader merge/deployment authority, but only if explicitly designed and earned.

The owner should deliberately promote authority. The orchestrator must not increase its own authority.

---

## Auto-merge policy

Auto-merge should be controlled by an explicit allowlist, not by vague confidence.

Directionally:

```yaml
autoMerge:
  allowedRisk:
    - low

  require:
    - lint
    - tests
    - e2e
    - independentReview
    - playwrightIfApplicable

  never:
    - databaseMigration
    - auth
    - billing
    - security
    - infrastructure
```

Even when configuration technically allows auto-merge, the orchestrator should be able to refuse:

> **I do not have sufficient evidence to trust this change for auto-merge.**

Configured authority is the maximum authority the system may exercise, not an instruction that it must exercise it.

---

## Verification and trust

A coding agent must never be the sole authority that its own work is correct.

At minimum, completion should rely on independent evidence outside the implementation agent.

Default deterministic verification should include, where the repository supports them:

- lint;
- typecheck;
- tests;
- build;
- end-to-end tests.

E2E is expected to become a standard verification layer for our SaaS repositories.

Playwright should be used for relevant browser/user-flow verification. Whether all applicable UI changes always require Playwright or only policy-selected changes remains an explicit product decision to validate through use.

For critical changes, independent model review is required. The long-term direction may be to require an independent review for all implementation work if cost/latency remain acceptable.

If tests pass but an independent reviewer identifies a credible architecture/security/scope violation within the issue contract, the work is not complete.

Model confidence never overrides failed deterministic evidence or unresolved blocking review findings.

---

## Diff inspection

The owner wants to inspect diffs, particularly while trust is still developing.

`READY_TO_MERGE` should therefore make the exact reviewed diff easy to inspect and should clearly identify the reviewed SHA.

Eventually low-risk work may be auto-merged under explicit policy, but the system should retain accessible diff/evidence history so that trust does not require blind delegation.

---

## Review semantics

Fresh reviewers should not inherit implementer reasoning by default.

Review findings remain classified as:

- `BLOCKER` — cannot safely complete;
- `DEFECT` — demonstrably wrong within current scope;
- `FOLLOW_UP` — useful potential work outside current scope.

Only blockers and defects authorize automatic remediation.

Follow-up work should become a **proposed issue**, not hidden scope expansion.

If a human or bot leaves a review comment:

```text
review comment
      ↓
clearly current scope?
      ├─ yes → remediate
      ├─ unclear → ask owner
      └─ new work → propose implementation-ready issue
                         ↓
                    owner approval
```

---

## CI follow-up

A PR should not become abandoned simply because asynchronous CI fails after the original local run.

The orchestrator should eventually monitor relevant CI for active PRs and, when a failure is clearly within current scope and policy allows it:

1. reopen/resume the run;
2. inspect the failure;
3. remediate within retry limits;
4. rerun required verification/review;
5. update the PR.

Ambiguous or repeated failures should result in a useful blocked handoff rather than indefinite looping.

---

## Persisted checkpoints and recovery

Workflow state must be durable.

Meaningful phases should produce recoverable state so a provider failure, process crash, machine restart or manual stop does not require starting over.

Candidate checkpoints include:

- ticket refined;
- plan accepted/recorded;
- implementation checkpointed;
- verification result;
- review result;
- remediation result;
- final reviewed SHA;
- PR created/updated.

After a crash, the orchestrator should show recovered state before continuing:

```text
Recovered run — Issue #42

Last durable checkpoint:
✓ implementation complete

Recovered state:
- branch: orchestrator/42-team-invites
- commit: a91d23f
- working tree: clean
- verification: not yet run
- previous worker: strong-coder
- spend: €0.61

Next action:
VERIFYING

[Resume] [Inspect] [Cancel]
```

Recovery should never silently assume ambiguous uncommitted work is safe.

---

## Useful blocked handoff

When retries/fallbacks are exhausted, `BLOCKED` should be actionable.

Example:

```text
BLOCKED — Issue #42

Goal:
Implement team invites.

What succeeded:
- schema added
- invitation service implemented
- unit tests added

What failed:
- E2E invitation acceptance still returns 409

Attempts:
1. primary implementation worker
2. remediation pass
3. approved fallback worker

Likely cause:
Existing membership uniqueness constraint conflicts with pending invitation transition.

Owner decision/action needed:
Choose whether invitation acceptance may reactivate an existing disabled membership.

Resume after decision:
dev-orchestrator resume 42
```

The objective is to preserve the value of all work already completed and minimize the cognitive load required for human takeover.

---

## Compact audit trail

The default summary should be compact but informative.

Example:

```text
#42 — Team invites

Result: READY_TO_MERGE
Risk: normal
Duration: 47m
Spend: €0.84

Planning            strong-reasoner
Implementation      strong-coder
Review              independent-review
Browser verify      Playwright

Verification:
✓ lint
✓ typecheck
✓ unit tests
✓ build
✓ E2E
✓ 4 Playwright scenarios

Review:
2 defects found
2 remediated
0 unresolved blockers

Owner decisions:
none

Reviewed SHA:
7ea91f2

Files changed:
12
```

Detailed logs/transcripts can exist behind this summary for debugging and later replay/audit work.

---

## Self-modification boundary

The orchestrator may propose improvements to itself.

It may not autonomously modify its own:

- source code;
- authority levels;
- routing policy;
- verification policy;
- budget policy;
- security boundaries;

and then continue operating under those changes without explicit owner approval.

Self-improvement must follow the same owner-reviewed development process as other meaningful engineering work.

---

## Sequential execution first

The near-term product should continue to run one active implementation issue at a time.

Parallelism introduces both textual and semantic conflicts:

- overlapping files;
- migrations/schema dependencies;
- shared APIs changing independently;
- package/dependency changes;
- architectural assumptions becoming stale.

Future safe parallelism may combine:

```text
dependency graph
      ↓
candidate independent issues
      ↓
predicted affected areas
      ↓
resource/path overlap rules
      ↓
isolated worktrees/containers
      ↓
rebase onto latest main
      ↓
full verification
      ↓
merge queue
```

Do not add concurrency merely to improve benchmark throughput. Sequential overnight execution can already deliver significant leverage.

---

## Execution isolation

Git worktrees are an acceptable near-term isolation primitive.

Longer-term per-run containers/VMs may provide stronger host and cross-run isolation, especially for unattended execution and third-party/open-source use.

Do not adopt heavier isolation infrastructure until real use demonstrates the need.

---

## Prompt quality

The orchestrator should encode prompt best practices centrally instead of requiring the user to repeatedly craft optimal instructions.

Prompt construction should combine:

- role-specific templates;
- effective repository policy;
- relevant issue context;
- bounded repository context;
- structured prior-state handoff;
- explicit verification expectations;
- explicit escalation conditions.

Prompts should not become a public-history artifact and should not expose internal model/harness attribution in target repositories.

---

## Relevant-context strategy

The coding harness should receive enough product/architecture context to execute correctly, but the orchestrator should avoid blindly injecting every repository document into every call.

Context depth may eventually be configurable, for example:

- `minimal`;
- `relevant` (default candidate);
- `deep`.

The orchestrator should determine which documents are authoritative and relevant. The coding harness remains responsible for interpreting them during implementation.

This area should be refined through actual token/correctness data rather than over-designed in advance.

---

## Local and hosted models

Local models should be first-class workers when hardware and quality permit.

Routing should consider:

- availability;
- health;
- context capacity;
- repo-specific suitability;
- budget;
- workflow role.

For overnight use, latency is less important than reliability and quality.

A future always-on Mac mini/Mac Studio can therefore act as one worker/provider without changing workflow semantics.

Local and cloud routing should remain hybrid rather than ideological.

---

## Future model learning/evaluation

The orchestrator may later collect repo-specific performance evidence such as:

- first-pass verification rate;
- review defect rate;
- remediation count;
- owner-intervention rate;
- cost per completed issue;
- context/session failures;
- time to completion.

This could eventually influence routing or support a benchmark/eval mode.

Do not make adaptive routing a V1 requirement. Start with explicit project-defined classes and deterministic fallback chains.

---

## Public history

Target repository history should describe the engineering work, not the machinery used to produce it.

Commits, PRs and changelogs should not advertise:

- model names;
- coding harnesses;
- AI-agent attribution;
- automation attribution.

Internal observability may record those details for evaluation, routing and cost analysis.

---

## Open-source and commercial direction

The project may eventually be released as open source.

A plausible future boundary is:

### Open / local core

- local CLI/orchestrator;
- repository workflow policy;
- harness adapters;
- BYOK/provider configuration;
- local models;
- refinement, execution, verification and review workflow;
- basic audit history.

### Potential paid layer

- hosted/managed persistence;
- managed always-on workers;
- team coordination;
- centralized organization policy;
- hosted audit/history;
- shared secrets/provider administration;
- multi-repository team views;
- notifications/integrations at scale;
- enterprise identity/governance where justified.

This boundary is not yet a committed business model. Internal utility remains the first validation gate.

---

## What this should not become

`dev-orchestrator` should not become:

- a replacement roadmap/project-management application;
- an IDE;
- a giant autonomous agent that invents its own work;
- a model vendor abstraction with no engineering workflow opinion;
- a prompt library marketed as orchestration;
- a dashboard-first SaaS before the CLI workflow proves itself;
- a system that trusts model self-assessment over deterministic evidence;
- a system that silently expands issue scope;
- a system that autonomously increases its own authority;
- an automatic production deployer in the near term;
- a highly distributed platform before single-worker reliability is excellent.

---

## Near-term product milestones

### Phase 1 — prove the single-issue workflow

- run real ROI Calculator issues end to end;
- validate resume/recovery;
- validate issue workflow parsing;
- validate exact-SHA review/verification guarantees;
- keep owner merge as final authority;
- collect failure cases rather than hiding them.

### Phase 2 — ticket refinement

- add repo-informed `refine <issue>` flow;
- propose issue rewrites;
- ask only unresolved owner questions;
- propose splits/prerequisites;
- require approval before GitHub issue/backlog mutation.

### Phase 3 — robust session/provider routing

- project-defined model classes;
- explicit role routing;
- approved fallback chains;
- usage/rate-limit handling;
- structured handoffs;
- hard spend ceilings;
- provider-health awareness.

### Phase 4 — stronger verification and trust

- standard lint/typecheck/test/build/E2E gates;
- Playwright policy for relevant changes;
- independent review defaults;
- compact reviewed-diff/audit summary;
- CI failure reopening/remediation.

### Phase 5 — daemon/overnight workflow

- detached execution;
- reliable persisted checkpoints;
- morning summary;
- GitHub plus messaging decision surfaces;
- sequential backlog consumption;
- dedicated always-on worker support.

### Phase 6 — earned autonomy

- explicit authority ladder;
- conservative low-risk auto-merge allowlists;
- orchestrator veto when evidence is weak;
- no automatic authority expansion;
- evaluate whether trust should be promoted per repository from actual usage.

### Later

- OpenCode/Claude Code/additional harness adapters;
- direct/OpenRouter-compatible execution where useful;
- local-model workers;
- Linear/other PM integrations;
- safe parallel execution;
- richer replay/evaluation;
- possible open-source release;
- possible hosted/team commercial layer.

---

## Open product questions

These should be answered through dogfooding rather than prematurely fixed:

- whether every applicable UI change should require Playwright or only selected classes;
- whether independent model review should become mandatory for every code change;
- whether authority/trust should be earned separately per repository;
- when cheaper-model-first escalation saves money versus creates waste;
- how much raw model transcript to retain;
- when worktree isolation should be replaced/supplemented by containers/VMs;
- when sequential execution becomes a real throughput bottleneck;
- whether reusable cross-repository workflow profiles create enough value to justify another configuration layer;
- how broad language/framework support should become before public release;
- the eventual open-source/paid boundary.

---

## Success definition

The product succeeds internally when the founder's development job changes from:

> operating coding agents

into:

> maintaining a high-quality roadmap, refining the work that matters, making consequential decisions, and reviewing trustworthy outcomes.

The ideal morning is not "the AI wrote a lot of code."

It is:

> **Several well-scoped backlog items progressed to verified PRs, blocked items explain exactly what they need, spend stayed within policy, and nothing confidently wrong was presented as finished.**
