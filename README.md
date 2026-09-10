# Dev Orchestrator

A small, issue-driven development workflow runner for solo-founder repositories.

The current implementation uses **Codex as the coding harness** and GitHub as the mobile control surface. The orchestrator owns workflow state, human decision gates, verification/review routing, model budgets and publication boundaries. A coding harness does not decide when its own work is complete or publish directly to `main`.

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

Edit `workflow.yml` so `repositoryPath` points to the absolute path of the locally cloned target repository.

The checked-in `workflow.example.yml` contains the complete current configuration, including verification retry budgets and model-budget bindings.

## Phone workflow

Start the next issue and stay alive for GitHub decisions:

```bash
pnpm dev -- run --watch
```

When owner judgement is required, the orchestrator comments on the target GitHub issue with the concrete question, recommendation and whether the answer is issue-only or durable.

Reply from the repository-owner account in GitHub mobile:

```text
/decision <your answer>
```

Only repository-owner decision comments are accepted. Replies are anchored to the latest owner-decision request so a process restart does not lose an answer already sent from the phone.

If the process was stopped:

```bash
pnpm dev -- resume --watch
```

Inspect saved state and evidence:

```bash
pnpm dev -- status
```

## Model budgets

The workflow does **not** choose a provider/model directly. It chooses a budget class from workflow role + issue risk:

```text
economy
balanced
coding
premium
critical
```

Current **Codex-harness** defaults are conservative and use models verified for the present coding workflow:

| Budget | Current Codex binding |
| --- | --- |
| economy | GPT-5.3-Codex / low |
| balanced | GPT-5.3-Codex / medium |
| coding | GPT-5.3-Codex / high |
| premium | GPT-5.6 Sol / high |
| critical | GPT-5.6 Sol / xhigh |

High-risk issues deterministically escalate judgement-heavy stages. Deterministic backlog/Git/GitHub/test/state operations use no model.

This abstraction is the basis for later OpenCode support. Under OpenCode, the same policy can bind economy/balanced to cheaper GPT-5.6 Luna/Terra or validated local models, while independent review can use a different provider/model family. None of that changes issue routing or the state machine.

See `docs/MODEL_BUDGETS.md` for the complete decision and target OpenCode mapping.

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
- `docs/MODEL_BUDGETS.md` — role/risk budget policy and OpenCode bridge
- `docs/ARCHITECTURE.md` — component and trust-boundary design
- `AGENTS.md` — execution constraints for changes to this repository
