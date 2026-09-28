# Dev Orchestrator

Dev Orchestrator is a CLI-first development control plane for turning approved product/engineering work into verified pull requests without requiring the owner to babysit coding agents.

The long-term goal is that the owner can operate primarily as a **product manager and designer**: define what should exist, the desired UX and important constraints, then let Dev Orchestrator drive the engineering loop toward working, secure and maintainable software with inspectable evidence.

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

## How the workflow works

Think of Dev Orchestrator as the careful operator between a GitHub issue and a
pull request. You decide what work matters. Codex does the repository work. Dev
Orchestrator records what happened, runs the required checks, and refuses to
present a pull request as ready without the required evidence.

```text
You choose an issue
        ↓
Dev Orchestrator checks that it is safe to start
        ↓
Codex plans and implements in a separate Git worktree
        ↓
Dev Orchestrator runs checks and requests fresh review
        ↓
It fixes bounded in-scope defects and checks again
        ↓
It pushes a branch and creates a pull request
        ↓
You inspect and merge the pull request
```

The roles stay deliberately separate:

- You own priorities, issue scope, material decisions, exceptions and every merge.
- The GitHub issue says what should change; the target repository supplies its
  durable engineering rules, backlog and test commands.
- Codex investigates, plans, edits and reviews inside the boundaries it receives.
- Dev Orchestrator owns state, checks, recovery, evidence and publication. A
  coding agent cannot declare its own work merge-ready.

### What happens during a run

1. **Preflight.** It confirms the issue is open, dependencies are closed, the
   target checkout is clean, no likely duplicate pull request exists, required
   tools and environment variables are available, and configured commands pass.
2. **Plan.** Codex reads the issue and repository. If it finds a material
   product, architecture, security or scope decision, the run pauses instead of
   guessing.
3. **Implement.** It creates a separate branch and worktree beside the target
   checkout. Codex changes files only there and makes a checkpoint commit.
4. **Verify and review.** The configured checks run on that exact commit. The
   workflow then requests independent review and, when policy requires it,
   security, browser, migration or external-service verification.
5. **Remediate.** Demonstrable in-scope defects can receive a limited repair
   attempt. Any code change repeats the relevant checks and reviews, so evidence
   never silently applies to newer code.
6. **Finalize.** After the reviewed commit passes final verification, it marks
   the configured backlog row complete, writes the changelog entry, pushes the
   issue branch and creates or reuses a pull request. It stops at
   `READY_TO_MERGE`; it never merges or deploys.

If a stage cannot prove that it is safe to continue, the normal outcome is
`BLOCKED`, with the reason and the next owner action in `status`. That is a safe
handoff, not a failed claim of completion.

### The commands in everyday language

| Command | Use it when | What it does |
| --- | --- | --- |
| `policy 123` | Before starting | Reads issue #123 and shows the checks, risk and review gates that would apply. It changes nothing. |
| `refine 123` | The issue is vague | Asks Codex to propose a clearer issue body. You inspect the preview and explicitly approve any GitHub update. |
| `run 123` | The issue is ready | Runs one chosen issue through the full workflow. |
| `run --backlog` | You want the next planned task | Selects the first unchecked backlog row and runs that one issue. |
| `status` | You need orientation | Shows the current state, worktree, checks, reviews, blocker and pull request. |
| `resume` | A run paused or the terminal stopped | Continues from the saved checkpoint when the evidence is still safe. |
| `recover-lock --confirm` | You have verified no run remains | Removes a stale lock; it never guesses that another process is gone. |

The command examples later in this README use the same syntax with `pnpm dev --`.

### A simple first-use routine

For your first real issue, use this sequence:

```bash
# 1. Understand what would happen. This is read-only.
pnpm dev -- policy 123 --config workflow.yml

# 2. Improve the issue only if it is not implementation-ready.
pnpm dev -- refine 123 --config workflow.yml

# 3. Start the work.
pnpm dev -- run 123 --watch --config workflow.yml

# 4. In another terminal, or after the run pauses, inspect its handoff.
pnpm dev -- status --config workflow.yml

# 5. After resolving an owner decision or blocker, continue it.
pnpm dev -- resume --config workflow.yml
```

When GitHub receives an owner-decision request, reply from the configured
decider account (`decisionOwner` in `workflow.yml`, defaulting to the
repository owner) with `/decision <your answer>`. Organisation-owned
repositories must set `decisionOwner` to a human login. When a pull request reaches
`READY_TO_MERGE`, inspect its diff and CI as you normally would, then merge it
yourself.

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

Later milestones build toward unattended sequential backlog execution, Playwright-backed frontend/browser proof, GitHub-first remote supervision, safe post-merge cleanup, replaceable harnesses/models and higher-level owner-approved product/design decomposition. These are roadmap directions, not claims about the current release.

## Install for personal use

Dev Orchestrator is currently run from a local clone. It is for one owner, one
GitHub repository and one active run at a time. Use macOS or Linux; Windows is
not supported yet.

You need:

- Node.js 20 or newer;
- pnpm 10.15.1 (Corepack is the simplest way to provide it);
- Git, with credentials that can push a branch to the target repository;
- the Codex CLI, authenticated for the account you want to use;
- a GitHub token available as `GITHUB_TOKEN`, able to read and update issues,
  create comments and pull requests, and read repository metadata.

Clone and validate the orchestrator once:

```bash
git clone https://github.com/jurreCNSDR/dev-orchestrator.git
cd dev-orchestrator
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

Authenticate Codex through its normal local CLI flow, then confirm that the
tools this machine will use are available:

```bash
codex --version
git --version
```

Keep the GitHub token out of `workflow.yml`, source control and shell history.
With an authenticated GitHub CLI, a session-only export is convenient:

```bash
export GITHUB_TOKEN="$(gh auth token)"
```

Otherwise, export a fine-grained token created for the target repository. Give
it only the repository, issues and pull-request access this workflow needs.

## Quickstart: run one issue

Use a separate, clean clone of the repository that Dev Orchestrator will change.
It treats that clone as the base checkout and creates an isolated sibling
worktree for implementation.

```bash
git clone git@github.com:your-account/your-repository.git ~/src/your-repository
cd ~/src/your-repository
git status --short
git fetch origin main
cd -
```

`git status --short` must produce no output. The target repository needs a
reachable `origin`, its configured base branch, a changelog, and a backlog row
in this form for every issue you intend to finish through the workflow:

```md
- [ ] #123 — Describe the work
```

Create a local configuration; it is ignored by Git because it contains your
machine paths and should remain personal:

```bash
cp workflow.example.yml workflow.yml
```

Change at least these values. Replace the validation commands with the target
repository's actual deterministic checks.

```yaml
repository: your-account/your-repository
repositoryPath: /absolute/path/to/your-repository
statePath: .dev-orchestrator/run.json
backlogPath: docs/BACKLOG.md
changelogPath: docs/CHANGELOG.md
baseBranch: main

validation:
  - pnpm lint
  - pnpm typecheck
  - pnpm test
  - pnpm build
```

Start with a read-only policy check. It confirms the issue is reachable and
shows the gates that will apply before a worktree is created:

```bash
pnpm dev -- policy 123 --config workflow.yml
```

If the issue needs clearer acceptance criteria, refine it first. This uses a
read-only Codex session and shows an issue-body preview. Enter `y` only if the
proposed replacement is correct; it updates the GitHub issue body but never
changes the target repository or backlog order.

```bash
pnpm dev -- refine 123 --config workflow.yml
```

Run the issue once the policy and issue are ready:

```bash
pnpm dev -- run 123 --config workflow.yml
```

The workflow performs preflight, plans, implements in an isolated worktree,
runs configured checks, performs the required reviews/remediation, updates only
the configured backlog and changelog during finalization, pushes an issue branch,
and creates or reuses a pull request. It stops at `READY_TO_MERGE`; you inspect
and merge the pull request yourself.

Use `--watch` when the machine should keep polling for an owner decision. When
the workflow asks on GitHub, reply from the repository-owner account with
`/decision <answer>`. Watch mode is a foreground command today, so keep the
terminal and machine running.

```bash
pnpm dev -- run 123 --watch --config workflow.yml
```

For backlog mode, select the first incomplete row instead of naming an issue:

```bash
pnpm dev -- run --backlog --config workflow.yml
```

`pnpm dev -- run` remains an alias for backlog mode. It does not process a
queue: v0.0.1 still runs exactly one issue.

## Everyday operation and recovery

Use status before starting another run, after a terminal interruption, or when
you need the worktree and evidence boundary for a pull request:

```bash
pnpm dev -- status --config workflow.yml
pnpm dev -- status --json --config workflow.yml
pnpm dev -- resume --config workflow.yml
```

`resume` reads the durable checkpoint and continues only where the state and Git
evidence are safe. If it reports a blocked state, resolve the stated condition
in the target worktree or GitHub before running it again.

`refine <issue>` inspects the target repository with the read-only Codex harness, displays evidence, material questions and a before/after issue-body preview, and updates only the body after an explicit `y`/`yes` terminal confirmation. Issues needing owner input or a split are informational only. The command never edits repository files, creates issues or changes backlog ordering.

`policy <issue>` is read-only and prints the effective workflow requirements, repository validation commands, risk, dependencies and per-field provenance. `run` prints the same compiled policy before planning or creating a worktree.

`status` prints a concise operator summary with the current state, durable checkpoint, worktree, SHAs, validation/review evidence, owner decision or blocker, retry counts, PR and recommended next action. Use `status --json` for the complete persisted state in scripts or debugging. `resume` prints this recovered status and safe next action before continuing. Interrupted write-capable work with ambiguous dirty changes remains blocked until the owner inspects and resolves it; it is never reported as completed.

## From personal tool to broader use

The current guide intentionally assumes one technically capable repository owner
who can inspect local Git state and approve every merge. It is the supported way
to use the project while v0.0.1 is proven on real work.

Before this becomes an installation path for other people, the project needs a
versioned release/install method, configuration onboarding and migrations,
clearer credential setup, and dogfooding evidence across real repositories.
It does not yet provide a hosted service, team accounts, background worker,
continuous backlog execution, first-class Playwright integration,
multi-repository scheduling, provider choice, automatic merge or deployment.
Those limits are deliberate: a broader audience should inherit the same evidence
and owner-control guarantees, not a weaker shortcut.

Only one workflow process may run for a configured state file. Execution supports
macOS and Linux; other platforms are refused. On interruption the runner stops
scheduling work and terminates supervised command, Git and harness process groups
before releasing its lock. Unknown shutdown leaves the lock in place.

If a lock is reported, inspect its PID/start time and descendants and use
`pnpm dev -- recover-lock --confirm --config workflow.yml` only after confirming
they have exited. Live local owners are refused; empty or corrupt locks require
the same explicit recovery. Locks are never reclaimed automatically. `status`
reports lock blockers on stderr, including when state is missing or invalid;
`status --json` keeps stdout reserved for valid state JSON.

Admission, release and recovery use a short-lived sibling `.lock.guard` to
serialize file operations. A crashed guard also blocks automatically. Stop all
workflow and recovery processes, inspect the guard metadata, then manually remove
only that stale guard before using `recover-lock`. Do not delete locks while any
owner or descendant may still be running.

Preflight and verification commands default to 120 seconds and 256 KiB combined
stdout/stderr. Overflow is a failure, even with exit code zero. Termination allows
one second after SIGTERM and one further second after SIGKILL. Output includes a
truncation marker within its byte cap; the minimum configured cap is 46 bytes.
Commands are trusted owner configuration. Strings use the existing argument
parser, not an implicit shell; prefer argv arrays, and invoke `sh -c` explicitly
when shell syntax is necessary. Process groups are lifecycle control, not a sandbox
against deliberately escaping scripts.

State schema version 1 is validated on both save and load. Limits are 1 MiB total,
16,000 UTF-8 bytes per ordinary string, 256 KiB per command output, 100 entries per
general collection/argv array, and 20 decision options/record destinations.
Diagnostic evidence can be truncated with a marker; decisions, policy, commands
and paths are rejected if oversized. Invalid state is never migrated, discarded,
or considered completed automatically. Inspect and preserve it for recovery;
moving it aside admits a new run, so first resolve any existing worktree or PR.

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

Long-term product split:

```text
owner: product / design / priorities / consequential decisions
                         ↓
                 Dev Orchestrator
                         ↓
        plan / implement / prove / review / repair
                         ↓
                 merge-ready software
```
