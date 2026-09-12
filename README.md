# Dev Orchestrator

Dev Orchestrator is a CLI-first development control plane for turning approved GitHub work into verified pull requests without requiring the owner to babysit coding agents.

Current status: **internal pre-release; building toward v0.0.1**.

The durable product contract lives in:

- [`docs/PRODUCT.md`](docs/PRODUCT.md)
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- [`docs/BACKLOG.md`](docs/BACKLOG.md)
- [`AGENTS.md`](AGENTS.md)

## v0.0.1 target

```text
rough GitHub issue
→ optional refinement
→ explicit issue / next backlog issue
→ deterministic preflight
→ plan
→ owner gate only when material
→ Codex implementation in isolated worktree
→ deterministic checks
→ required independent review
→ bounded remediation
→ final verification
→ merge-ready PR
→ owner inspects diff + merges
```

v0.0.1 is deliberately single-repository, single-active-run, GitHub + Codex and owner-merge only.

Multi-provider routing, OpenCode, local models, cost optimization, daemon mode, parallelism, auto-merge and hosted/team features are later hypotheses, not current scope.

## What already exists

The repository already contains prototype implementations for:

- backlog issue selection;
- GitHub issue/decision/PR integration;
- deterministic preflight;
- persistent local run state;
- isolated Git worktrees;
- Codex CLI harness abstraction;
- role/risk model invocation policy;
- baseline/special verification;
- independent/security review;
- bounded remediation;
- exact reviewed-SHA evidence boundaries;
- backlog/changelog finalization;
- merge-ready PR creation.

The v0.0.1 backlog focuses on making this loop deterministic, testable, operator-friendly and proven against real ROI Calculator work rather than adding more breadth.

## Current prerequisites

- Node.js 20+
- pnpm 10.15.1
- `git`
- authenticated Codex CLI
- GitHub access via `GITHUB_TOKEN`

## Current local setup

```bash
pnpm install --frozen-lockfile
cp workflow.example.yml workflow.yml
```

Edit `workflow.yml` to point at an existing clean local target repository clone.

Example:

```yaml
repository: jurreCNSDR/roi-calculator
repositoryPath: /absolute/path/to/roi-calculator
backlogPath: docs/BACKLOG.md
changelogPath: docs/CHANGELOG.md
baseBranch: main
```

If GitHub CLI is authenticated:

```bash
export GITHUB_TOKEN="$(gh auth token)"
```

Do not commit secrets or machine-specific `workflow.yml` values.

## Current CLI

The current prototype supports:

```bash
pnpm dev -- status
pnpm dev -- status --json
pnpm dev -- policy <issue> [--config workflow.yml]
pnpm dev -- refine <issue> [--config workflow.yml]
pnpm dev -- run <issue> --watch
pnpm dev -- run --backlog --watch
pnpm dev -- run --watch
pnpm dev -- resume --watch
```

`refine <issue>` inspects the target repository with the read-only Codex harness, displays evidence, material questions and a before/after issue-body preview, and updates only the body after an explicit `y`/`yes` terminal confirmation. Issues needing owner input or a split are informational only. The command never edits repository files, creates issues or changes backlog ordering.

`run <issue>` executes that GitHub issue through the normal workflow, regardless of its position in the configured backlog. Finalization still requires a matching backlog row. Use `run --backlog` to select the first incomplete backlog row; `run` without a target remains a backwards-compatible alias.

`policy <issue>` is read-only and prints the effective workflow requirements, repository validation commands, risk, dependencies and per-field provenance. `run` prints the same compiled policy before planning or creating a worktree.

`status` prints a concise operator summary with the current state, durable checkpoint, worktree, SHAs, validation/review evidence, owner decision or blocker, retry counts, PR and recommended next action. Use `status --json` for the complete persisted state in scripts or debugging. `resume` prints this recovered status and safe next action before continuing. Interrupted write-capable work with ambiguous dirty changes remains blocked until the owner inspects and resolves it; it is never reported as completed.

Only one workflow process may run for a configured state file. If a lock is
reported, inspect its PID/start time and use `recover-lock --confirm` only
after confirming the owner process has exited; stale locks are never reclaimed
automatically. Preflight and verification commands are bounded to 120 seconds
and 256 KiB output by default. String commands are trusted shell configuration;
argv arrays avoid shell parsing.

When an owner decision is required, the current GitHub flow accepts:

```text
/decision <answer>
```

A successful current run stops at `READY_TO_MERGE`. It does not merge or deploy.

## Development

The repository validation baseline is:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run the full baseline before opening a pull request or handing work to the owner.

## Product philosophy

The most damaging failure is not a slow or blocked run. It is a run that confidently claims incorrect work is complete.

Default invariant:

> **When uncertain, do less and ask.**

Dev Orchestrator should optimize in this order:

1. quality floor;
2. owner attention;
3. cost;
4. throughput.

The model is a replaceable worker. The orchestrator owns engineering-process reliability.
