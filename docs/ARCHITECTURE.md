# Architecture

## Purpose

`dev-orchestrator` coordinates issue-driven development work without making a coding harness, model, plugin or chat session the source of truth for workflow state or completion.

The architecture separates:

1. **repository contract** — backlog, GitHub issue, workflow requirements, AGENTS.md and durable project docs
2. **control plane** — state machine, pre-flight, human gates, verification/review policy, retry budgets and publication rules
3. **model policy** — workflow role/risk → budget class
4. **coding harnesses** — Codex first; OpenCode/Claude Code later; replaceable without changing workflow semantics
5. **native integrations** — thin Codex/Claude Code/OpenCode plugin shells over the same core
6. **GitHub control surface** — issue/PR state, comments and phone-friendly owner interaction

## Architectural rule

`dev-orchestrator` should be **plugin-native but not plugin-owned**.

Native plugins provide convenient commands, status, notifications and host registration. The standalone core remains authoritative for long-running state, routing, verification/review and publication. This preserves overnight execution and allows one run to use different harnesses/providers without tying process lifetime to one coding product.

See `docs/HARNESS_INTEGRATIONS.md`.

## Repository contract

The target repository is authoritative.

- `docs/BACKLOG.md` provides intended issue order.
- Each GitHub issue provides acceptance criteria, dependencies, verification requirements and `Workflow requirements` routing metadata.
- `AGENTS.md` and durable project docs constrain implementation choices.

The orchestrator does not infer a generic workflow when the issue already states one.

## Control plane

### CLI

Current commands:

- `run` — start work on the next executable backlog issue
- `resume` — continue a persisted non-terminal run
- `status` — inspect persisted state

`--watch` allows owner decisions to be answered from GitHub while the process remains running.

The CLI is also the initial stable integration boundary. Native plugins should call the core rather than duplicate workflow logic.

A small daemon/control API may be added later for overnight service operation, plugins, a mobile UI and remote workers.

### Pre-flight

Pre-flight is deterministic and occurs before model work. It checks relevant issue/repository/environment conditions such as:

- issue is open
- dependencies are closed
- no open PR already appears to handle the issue
- target repository is clean
- configured environment variables exist
- configured local tools are available
- production-credential boundaries are not crossed autonomously

### Workflow engine

The workflow engine owns state transitions. A coding session cannot transition itself to merge-ready.

Current states include:

```text
IDLE
SELECTING
PREFLIGHT
PLANNING
WAITING_FOR_OWNER
IMPLEMENTING
VERIFYING
SPECIAL_VERIFYING
REVIEWING
SECURITY_REVIEWING
FIXING
FINAL_VERIFY
FINALIZING
READY_TO_MERGE
COMPLETED
BLOCKED
FAILED
CANCELLED
```

The exact route through these states is compiled from the issue's `Workflow requirements` plus observed implementation evidence.

### Owner decisions

Owner decisions are explicit state, not conversational side effects.

A decision request records:

- category
- question
- recommendation/options
- issue-only vs durable scope
- durable files that should capture the answer where relevant

Only repository-owner `/decision ...` comments are accepted. GitHub is the V1 mobile control surface.

### Evidence store

V1 uses an atomic local JSON state file under `.dev-orchestrator/`. It persists:

- parsed issue policy
- plan
- owner decisions
- execution output
- deterministic validation
- special-verification evidence
- independent/security reviews
- remediation context
- exact Git SHAs associated with evidence
- PR metadata

Evidence is reusable only when it applies to the exact current commit SHA.

SQLite/Postgres is intentionally deferred until concurrent/multi-repository operation justifies it.

## Git/worktree boundary

Each issue executes in an isolated Git worktree and issue branch.

Implementation/remediation is checkpointed before independent verification/review. Reviews evaluate a concrete commit/diff rather than an unstable working tree.

Before finalization, `HEAD` must still equal the reviewed implementation SHA. Finalization may then modify only configured project-record files such as backlog/changelog. Any unexpected code/config change after review blocks publication.

This creates the invariant:

> the implementation proposed for merge is the implementation that passed the required reviews.

## Verification architecture

### Deterministic verification

Configured shell commands run directly and exit codes are authoritative.

### Specialized verification

Issue workflow metadata can route to browser, migration or external-service verification. Conditional requirements are resolved using issue context and actual changed files.

Specialized verification may use a model/harness to drive tools and summarize evidence, but it may not mutate tracked implementation scope.

## Review architecture

Independent review and adversarial security review are distinct roles. Each runs in a fresh harness session when the issue requires it.

Only `BLOCKER`/`DEFECT` findings authorize remediation. `FOLLOW_UP` discoveries remain outside current scope.

Review and verification remediation use separate bounded budgets so one type of failure cannot consume the other's retry allowance.

## Model policy layer

Workflow code never selects a provider because a model says it wants one.

The control plane resolves:

```text
workflow role + issue risk
        ↓
ModelBudgetClass
        ↓
ModelInvocationProfile
```

Current durable budget classes are:

```text
economy
balanced
coding
premium
critical
```

Concrete provider/model bindings are configuration. The model policy is deliberately cross-provider; Chinese/open-weight, Western cloud and local models are evaluated under the same role-specific quality threshold.

See `docs/MODEL_BUDGETS.md`.

## Harness abstraction

Conceptually:

```ts
interface CodingHarness {
  plan(cwd, prompt, profile): Promise<PlanResult>;
  implement(cwd, prompt, profile): Promise<ExecutionResult>;
  review(cwd, prompt, profile): Promise<ReviewResult>;
  remediate(cwd, prompt, profile): Promise<ExecutionResult>;
  verify(cwd, prompt, profile): Promise<SpecialVerificationResult>;
}
```

V1 implements `CodexCliHarness` through `codex exec`.

Future harnesses should implement the same contract rather than becoming separate workflow engines. An OpenCode harness is especially valuable because it unlocks provider-qualified cloud and local model bindings. Claude Code can later serve as another implementation/review harness and native control surface.

## Native integration layer

The target shape is:

```text
Codex plugin/skill ─┐
Claude Code plugin ─┼──→ core CLI/API
OpenCode plugin ────┘       ↓
                       workflow engine
                            ↓
                      selected harness
```

Plugins may expose commands, status, notifications, host-specific hooks and harness registration. They must not own authoritative workflow state.

This keeps the same overnight run alive even if an interactive coding client closes or a later stage uses a different model family.

## Publication boundary

The orchestrator—not implementation/review sessions or native plugins—owns:

- issue workflow comments
- owner-input requests
- checkpoint/finalization boundaries
- branch push
- PR creation
- completion summaries

V1 stops at a merge-ready PR. Owner merge remains intentional.

## Security boundaries

- Credentials remain outside prompts whenever possible.
- Planning/review sessions are read-only.
- Implementation/remediation receives workspace-write permission only.
- Special verification may write test/cache artifacts but must leave the tracked/unignored worktree clean.
- `/decision` replies are accepted only from the repository owner.
- Destructive Git operations are outside the workflow.
- Production credentials/mutations and deployment remain explicit owner boundaries.
- Public history describes work/evidence and does not mention internal tools/models/automation.
- Remote model providers must be evaluated for source-code/data handling; secrets remain excluded regardless of provider.

## Evolution path

The next architecture steps should happen only when usage justifies them:

1. prove the optimized Codex workflow against real issues
2. add representative workflow evals plus model cost/latency/error telemetry
3. benchmark cross-provider candidates, including DeepSeek/Qwen/Kimi/MiniMax/GLM and local models
4. add an `OpenCodeHarness` plus thin OpenCode plugin over the existing core
5. test cross-model independent review
6. add Claude Code and Codex native plugin shells as control surfaces
7. bind low-risk budget classes to validated cheap/local models
8. add a daemon/control API for true overnight/background service operation
9. replace JSON state with SQLite/Postgres when concurrent/multi-repo workers arrive
10. add remote workers and a dedicated mobile UI only when GitHub becomes limiting
