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
- `pnpm`
- `git`
- authenticated Codex CLI
- GitHub access via `GITHUB_TOKEN`

## Current local setup

```bash
pnpm install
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
pnpm dev -- run --watch
pnpm dev -- resume --watch
```

`run` currently selects the next executable backlog issue. Explicit `run <issue>` and `refine <issue>` are v0.0.1 backlog work, not yet implemented.

When an owner decision is required, the current GitHub flow accepts:

```text
/decision <answer>
```

A successful current run stops at `READY_TO_MERGE`. It does not merge or deploy.

## Development

The desired repository baseline is:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Issue #1 establishes/fixes any missing pieces of that baseline. Until then, use only scripts that actually exist; do not infer success for unavailable commands.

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
