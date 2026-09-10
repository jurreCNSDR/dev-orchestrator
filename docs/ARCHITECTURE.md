# Architecture

## Purpose

`dev-orchestrator` coordinates issue-driven development work without making the coding harness the source of truth for workflow state or completion.

The V1 architecture deliberately separates:

1. **control plane** — state machine, human gates, verification policy and publication rules
2. **coding harness** — Codex first; replaceable later
3. **repository contract** — backlog, issues, AGENTS.md and durable project docs
4. **GitHub control surface** — issue/PR state, comments and phone-friendly owner interaction

## Components

### CLI

Entry point for commands such as:

- `run <repo>` — start/resume work on the next executable issue
- `status` — inspect current run
- `resume` — continue after owner input

### Repository adapter

Reads target-repository configuration, `docs/BACKLOG.md`, the selected GitHub issue, and relevant project metadata.

V1 assumes the target repository is already cloned locally. The GitHub API is used for issue/PR metadata and comments; Git is used for branches/worktrees and publication.

### Workflow engine

Owns the state machine. A coding session cannot transition itself to completed.

States:

```text
IDLE
SELECTING
PLANNING
WAITING_FOR_OWNER
IMPLEMENTING
VERIFYING
REVIEWING
FIXING
FINAL_VERIFY
READY_TO_MERGE
COMPLETED
BLOCKED
FAILED
CANCELLED
```

### Harness abstraction

```ts
interface CodingHarness {
  plan(input: PlanInput): Promise<PlanResult>;
  implement(input: ImplementInput): Promise<ExecutionResult>;
  review(input: ReviewInput): Promise<ReviewResult>;
  remediate(input: RemediationInput): Promise<ExecutionResult>;
}
```

V1 implements `CodexCliHarness` via `codex exec`.

Future adapters may include OpenCode or another local/OpenAI-compatible harness without changing workflow semantics.

### Verification

Validation commands are deterministic process executions configured by the target repository. Exit codes are authoritative. Agent claims are not.

### State store

V1 uses a small local JSON state file under `.dev-orchestrator/` in the orchestrator working directory. It is atomic and adequate for one active runner. SQLite is the next step if concurrency/multi-repo operation becomes necessary.

### GitHub publication

The orchestrator—not the implementation session—owns:

- workflow comments
- PR creation
- owner-input requests
- completion summaries

V1 stops at a merge-ready PR. Automatic merge is intentionally out of scope.

## Security boundaries

- Target repository credentials remain outside prompts.
- The implementation harness receives only the filesystem/tool permissions required for implementation.
- Reviewer sessions are fresh and should not receive implementation reasoning.
- Destructive Git operations are not permitted by the workflow.
- Production deployment, production credentials and merge-to-main remain outside V1.
- Generated public history must describe the change, not the automation mechanism.

## Evolution path

Only after the Codex V1 proves reliable:

1. replace JSON with SQLite/Postgres if needed
2. add GitHub webhook/polling based phone approvals
3. add an OpenCode harness adapter
4. add role/model profiles
5. add local inference providers
6. add remote workers and multi-repository scheduling
