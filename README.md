# Dev Orchestrator

A small, issue-driven development workflow runner for solo-founder repositories.

The first implementation deliberately uses **Codex as the coding harness** and GitHub as the mobile control surface. The orchestrator owns workflow state, human decision gates, independent review, deterministic verification, and publication boundaries. The coding harness does not decide when work is complete or publish directly to `main`.

## V1 workflow

```text
select next backlog issue
  ↓
plan
  ↓
owner gate only when materially required
  ↓
implement in isolated worktree
  ↓
deterministic verification
  ↓
fresh independent review
  ↓
bounded remediation/re-review
  ↓
final deterministic verification
  ↓
update backlog + changelog
  ↓
commit + push issue branch
  ↓
create merge-ready PR
```

The owner is interrupted only for a real product/architecture/security/data/billing/infrastructure/irreversible decision, or when bounded remediation cannot get the work to a passing state.

## Requirements

- Node.js 20+
- `pnpm`
- `git`
- Codex CLI installed and authenticated
- a locally cloned target repository
- a GitHub token with access to the target repository (`GITHUB_TOKEN`)

If GitHub CLI is already authenticated, a convenient local shell setup is:

```bash
export GITHUB_TOKEN="$(gh auth token)"
```

Do not commit tokens or put them into workflow configuration.

## Setup

```bash
git clone https://github.com/jurreCNSDR/dev-orchestrator.git
cd dev-orchestrator
pnpm install
cp workflow.example.yml workflow.yml
```

Edit `workflow.yml` so `repositoryPath` points to the absolute path of the local target repository.

Example for ROI Calculator:

```yaml
repository: jurreCNSDR/roi-calculator
repositoryPath: /Users/you/code/roi-calculator
backlogPath: docs/BACKLOG.md
baseBranch: main
maxReviewCycles: 2
validation:
  - pnpm lint
  - pnpm typecheck
  - pnpm test
  - pnpm build
```

## Commands

Start the next issue and stay alive for phone-based GitHub decisions:

```bash
pnpm dev -- run --watch
```

When the workflow needs input, it comments on the target GitHub issue. Reply from GitHub mobile with:

```text
/decision <your answer>
```

The runner polls the issue and continues automatically.

If the runner was stopped while waiting for input:

```bash
pnpm dev -- resume --watch
```

Inspect saved state:

```bash
pnpm dev -- status
```

Run repository checks:

```bash
pnpm typecheck
pnpm test
pnpm build
```

## Current boundaries

V1 intentionally does **not**:

- merge to `main`
- deploy to production
- hold production credentials
- autonomously change issue scope
- run multiple repositories concurrently
- provide a custom dashboard
- route between multiple model providers
- use OpenCode/local inference yet

A successful run ends at `READY_TO_MERGE`; the pull request contains `Closes #<issue>` so the target issue closes when the owner merges.

## Design

See:

- `docs/ARCHITECTURE.md`
- `docs/WORKFLOW.md`
- `AGENTS.md`

The harness boundary is intentionally replaceable so OpenCode and local/OpenAI-compatible models can be added later without rewriting workflow semantics.
