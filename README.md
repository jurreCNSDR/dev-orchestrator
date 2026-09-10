# Dev Orchestrator

A small, issue-driven development workflow controller for solo-founder repositories.

The current implementation uses **Codex as the first coding harness** and GitHub as the mobile control surface. The orchestrator owns workflow state, human decision gates, verification/review routing, model budgets and publication boundaries. A coding harness does not decide when its own work is complete or publish directly to `main`.

The long-term design is **standalone core + thin native integrations** for Codex, Claude Code and OpenCode. The core remains harness-independent so it can run overnight, persist state, switch providers/models and later use local inference without being coupled to one coding product.

## Getting started

### 1. Prerequisites

Install:

- Node.js 20+
- `pnpm`
- `git`
- Codex CLI, authenticated
- GitHub CLI (`gh`) or another way to provide `GITHUB_TOKEN`

Clone both the orchestrator and the target repository on the same machine:

```bash
git clone git@github.com:jurreCNSDR/dev-orchestrator.git
git clone git@github.com:jurreCNSDR/roi-calculator.git
```

### 2. Install the orchestrator

```bash
cd dev-orchestrator
pnpm install
cp workflow.example.yml workflow.yml
```

### 3. Configure the target repository

Edit `workflow.yml` and point `repositoryPath` to the **absolute local path** of the target repository:

```yaml
repository: jurreCNSDR/roi-calculator
repositoryPath: /Users/you/code/roi-calculator
backlogPath: docs/BACKLOG.md
changelogPath: docs/CHANGELOG.md
baseBranch: main
```

The checked-in `workflow.example.yml` contains the complete configuration, including verification retry budgets and model-budget bindings.

### 4. Provide GitHub access

If GitHub CLI is already authenticated:

```bash
export GITHUB_TOKEN="$(gh auth token)"
```

Do not commit tokens or place them in `workflow.yml`.

### 5. Prepare the target repository

The target repository should be on an up-to-date, clean base branch:

```bash
cd /Users/you/code/roi-calculator
git checkout main
git pull
git status
```

Then return to `dev-orchestrator`.

### 6. Inspect current state

```bash
pnpm dev -- status
```

A fresh installation should report that no saved workflow run exists.

### 7. Run the next issue

```bash
pnpm dev -- run --watch
```

The orchestrator reads the next executable backlog issue, parses its workflow requirements, creates an isolated worktree, plans, implements, verifies and reviews it. It only stops for owner input when the issue contract or a newly discovered material decision requires it.

When owner judgement is required, reply on the target GitHub issue from the repository-owner account:

```text
/decision <your answer>
```

With `--watch`, the workflow resumes automatically.

If the process was stopped:

```bash
pnpm dev -- resume --watch
```

A successful run ends at `READY_TO_MERGE` with a merge-ready pull request. V1 does not merge or deploy automatically.

## Core idea

The GitHub issue already knows how it should be executed.

`dev-orchestrator` parses the issue's `Workflow requirements` section and builds the execution path from it rather than applying the same expensive workflow to every issue.

Example:

```md
## Workflow requirements
- Normal implementation flow: Yes
- Owner architecture decision first: No
- Fresh independent review: Yes
- Adversarial security review: Yes
- Browser verification: No
- Migration verification: No unless the approved contract requires an additive change
```

## Optimized workflow

```text
BACKLOG
  ↓
deterministic pre-flight
  ↓
parse issue workflow requirements + risk
  ↓
plan
  ├─ known/new material owner decision → GitHub phone gate
  └─ ordinary reversible choices → continue automatically
  ↓
normal implementation OR accepted research/decision recording flow
  ↓
baseline deterministic verification
  ↓
checkpoint commit
  ↓
issue-routed special verification
  ├─ browser when required
  ├─ migration when required
  └─ external service when required
  ↓
issue-routed fresh reviews
  ├─ independent review when required
  └─ separate adversarial security review when required
  ↓
bounded remediation + re-verification/re-review
  ↓
final deterministic verification
  ↓
assert exact reviewed implementation SHA
  ↓
update backlog + changelog only
  ↓
push issue branch + create/reuse merge-ready PR
```

The owner is interrupted only for a material product/architecture/security/data/billing/infrastructure/scope/irreversible decision, a production boundary, or a blocker the bounded workflow cannot resolve safely.

## Model budgets

The workflow does **not** choose a provider/model directly. It chooses a budget class from workflow role + issue risk:

```text
economy
balanced
coding
premium
critical
```

Current Codex-harness defaults use models known to work well with the current Codex flow. These are **not** the long-term model strategy.

The target provider policy is deliberately cross-provider. OpenAI, Anthropic, DeepSeek, Qwen, Kimi, MiniMax, GLM and validated local models can all compete for each budget class. Bindings should be selected by repository-specific evals and actual cost/latency, not vendor loyalty.

Chinese/open-weight models are especially interesting for high-volume economy, balanced and coding roles because current API pricing can be dramatically lower than premium frontier models. High-risk and security roles should only move after they clear the same eval threshold.

See `docs/MODEL_BUDGETS.md` for the complete policy and candidate models.

## Native integrations

`dev-orchestrator` should not become three separate implementations.

The intended shape is:

```text
Codex plugin/skill ─┐
Claude Code plugin ─┼─→ dev-orchestrator core
OpenCode plugin ────┘
                         ↓
                 state + routing + GitHub
                         ↓
                 selected coding harness/model
```

The native integrations provide convenient commands, status and handoff from inside each coding environment. The standalone core remains authoritative for long-running workflows, persistent state, cross-provider routing and overnight operation.

See `docs/HARNESS_INTEGRATIONS.md`.

## Phone workflow

Start the next issue and stay alive for GitHub decisions:

```bash
pnpm dev -- run --watch
```

When owner judgement is required, the orchestrator comments on the target GitHub issue with the concrete question, recommendation and whether the answer is issue-only or durable.

Only repository-owner decision comments are accepted. Replies are anchored to the latest owner-decision request so a process restart does not lose an answer already sent from the phone.

Inspect saved state and evidence with:

```bash
pnpm dev -- status
```

## Safety and scope boundaries

V1 intentionally does **not**:

- merge to `main`
- deploy to production
- autonomously use production credentials
- silently broaden issue scope
- allow reviewers to turn suggestions into current-issue scope
- automatically create backlog work from reviewer suggestions
- run multiple repositories concurrently
- provide a custom dashboard
- use OpenCode/local inference yet

Material reviewer follow-ups are preserved in the PR/changelog for later triage rather than automatically creating issues. This avoids letting a reviewer grow the backlog without owner/product prioritization.

A successful run ends at `READY_TO_MERGE`. The pull request contains `Closes #<issue>` so the target issue closes when the owner merges.

## Evidence boundary

Verification and review evidence is associated with exact Git commit SHAs. If implementation changes, required special verification and reviews run again.

Before finalization, `HEAD` must equal the reviewed implementation SHA. After review, only the configured backlog/changelog files may change before the branch is pushed.

## Development

Run repository checks:

```bash
pnpm typecheck
pnpm test
pnpm build
```

## Design docs

- `docs/WORKFLOW.md` — complete execution contract and human gates
- `docs/MODEL_BUDGETS.md` — role/risk budget policy and cross-provider model strategy
- `docs/HARNESS_INTEGRATIONS.md` — standalone core + native Codex/Claude Code/OpenCode integration strategy
- `docs/ARCHITECTURE.md` — component and trust-boundary design
- `AGENTS.md` — execution constraints for changes to this repository
