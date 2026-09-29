# Quickstart: your first Dev Orchestrator PR

Dev Orchestrator takes **one open GitHub issue** in a repository you own, asks Codex to work on it in a separate Git worktree, runs your configured checks, reviews the result and opens a pull request. **You inspect and merge the PR yourself.** This is a local, pre-release tool for macOS or Linux; keep the terminal running for a watched run.

If you are setting this up for Jurre's ROI Calculator checkout, use the [ROI Calculator guide](roi-calculator.md) instead.

## 1. Check the prerequisites

You need:

- Node.js 20 or newer; use the target repository's higher minimum if it has one.
- Git with permission to push to the target GitHub repository.
- [Corepack](https://nodejs.org/api/corepack.html) and pnpm (this project pins pnpm 10.15.1).
- The **Codex CLI**, installed and signed in for the account you intend to use. Check that `codex --version` works. Codex is the only supported coding harness right now.
- A fine-grained GitHub personal access token scoped to the single target repository for the orchestrator API; configure Git push authentication separately (a credential helper or SSH key). GitHub CLI is optional.
- An open GitHub issue and a target repository with `docs/BACKLOG.md` and `docs/CHANGELOG.md` (or matching paths you configure). Put the issue in the backlog as `- [ ] #123 — Describe the work` before running it.

In your terminal, check the tools:

```bash
node --version
git --version
codex --version
gh auth status # optional: checks your GitHub CLI sign-in
```

If a required command is missing, install or sign in to that tool first. `gh auth status` is optional and does not prove that your fine-grained token has the required permissions. Never paste tokens into `workflow.yml` or commit them.

## 2. Install Dev Orchestrator

Clone the orchestrator **separately** from the repository you want it to change:

```bash
git clone https://github.com/jurreCNSDR/dev-orchestrator.git
cd dev-orchestrator
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

All commands must finish successfully. Keep this terminal in `dev-orchestrator` for the commands below. There is no global install command; you run it from this clone with `pnpm dev --`.

Create a **fine-grained personal access token** restricted to your single target repository and supply it as `GITHUB_TOKEN` to the orchestrator process using your private credential manager. Set it again for each new terminal session. Avoid using `gh auth token` here: it may return a broad account token.

Grant the token these repository permissions:

| Permission | Access needed for |
| --- | --- |
| Issues: read and write | Read issues, dependencies and comments; post decision/blocker comments; update approved refinements |
| Pull requests: read and write | Find/reconcile open PRs and create a PR |
| Contents: read and write | Required only if the same token authenticates Git fetch/push through your credential helper; otherwise configure Git transport separately |
| Metadata: read | Included automatically with fine-grained tokens |

The GitHub API client uses `GITHUB_TOKEN` **inside the orchestrator process**. Harness and configured-command children do not receive it. `git push` uses your operator-configured Git credential helper or SSH authentication; if your helper uses the same fine-grained token, it needs Contents: read and write. Confirm your Git transport can push to `origin` before starting a run.

## 3. Prepare the repository you want to change

Use a **separate local clone** of your target repository, not the orchestrator clone. For a new clone (replace the account and repo name):

```bash
git clone https://github.com/your-account/your-repository.git ~/your-repository
cd ~/your-repository
git status --short
git fetch origin main
```

`git status --short` should print **nothing**. If it prints files, stop and resolve those changes yourself; do not delete work just to make the check pass. Replace `main` if your repository's base branch has a different name. Check that its backlog and changelog files exist, and install that repo's dependencies/tools according to its README so its validation commands can run. Then return to the orchestrator clone:

```bash
cd /absolute/path/to/dev-orchestrator
```

Use the actual path where you cloned it; paths in this guide are examples.

## 4. Point Dev Orchestrator at the target

From the `dev-orchestrator` directory:

```bash
cp workflow.example.yml workflow.yml
```

Open `workflow.yml` in your editor. At minimum, replace the sample values with your own:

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

`repositoryPath` must be the absolute path to the **top level of your target clone**, not a symlink and not the orchestrator directory. Change `validation` to the **real commands in your target repo**, not the commands that validate Dev Orchestrator. Make sure the configured backlog/changelog paths exist inside the target. Keep the other settings in the copied example unless you know you need to change them. `workflow.yml` is ignored by Git in this project; the local run state is under `.dev-orchestrator/` in the **orchestrator** clone. `statePath` must stay outside the target repository: a state file inside the target leaves it permanently dirty, so preflight keeps failing with “Target repository has uncommitted changes”.

Size the command output bound once per repository. In the target clone, measure each configured command (combined stdout/stderr):

```bash
eval "pnpm lint" 2>&1 | wc -c
eval "pnpm typecheck" 2>&1 | wc -c
eval "pnpm test" 2>&1 | wc -c
eval "pnpm build" 2>&1 | wc -c
```

Set `commandLimits.maxOutputBytes` in `workflow.yml` with headroom over the largest result (the shipped example uses `1048576` after measuring ~310 KiB of test output). If a command later exceeds the bound, the run blocks for owner attention naming the command and the bound — raise the bound and resume. An overflow never schedules remediation for a defect that does not exist.

## 5. Run one issue

Replace `123` below with the number of an open issue in your target repo. Still in `dev-orchestrator`:

```bash
pnpm dev -- policy 123 --config workflow.yml
```

This is read-only: check the printed repository paths, requirements and validation commands. If the issue is too vague, optionally preview a rewrite:

```bash
pnpm dev -- refine 123 --config workflow.yml
```

Refinement asks for your explicit `y` before updating the GitHub issue. It does not start implementation. Once the issue and policy look right:

```bash
pnpm dev -- run 123 --watch --config workflow.yml
```

Keep this terminal and machine running. `--watch` polls for owner answers if a material decision is needed. On the GitHub issue, reply **from the configured decider account (`decisionOwner` in `workflow.yml`, defaulting to the repository owner)** with `/decision <your answer>` when requested. Organisation-owned repositories must set `decisionOwner` to your human login, otherwise preflight blocks before any write-capable work. Without `--watch`, the run stops at the decision gate and you can continue it later.

Use a literal space after `/decision` and a nonempty answer; `/Decision yes`
also works, but `/decision: yes` or a newline immediately after the command
does not. The comment must be created strictly later than the request—even a
same-second reply needs a new comment. Editing can correct syntax but cannot
change creation time. Rejected decision-like replies produce a local diagnostic
once per poll (or in the non-watch resume error), identifying the reason and
comment metadata without quoting the answer. `status` retains the last observed
rejection until the gate is answered or replaced; it does not poll GitHub.

Want the first unchecked issue in `docs/BACKLOG.md` instead? Use `pnpm dev -- run --backlog --watch --config workflow.yml`. It runs **one issue**, not the whole backlog. Either selection method still checks issue dependencies and preflight.

## 6. Check the result or continue after an interruption

In another terminal opened in `dev-orchestrator` (with the same config and credentials), or after the first command stops:

```bash
pnpm dev -- status --config workflow.yml
```

If paused, answer the decision or resolve the blocker described there, then run:

```bash
pnpm dev -- resume --config workflow.yml
```

`BLOCKED` means it stopped rather than guessing. If a lock remains after a crash, inspect the reported PID and any child processes first. Only when they have **all exited**, use `pnpm dev -- recover-lock --confirm --config workflow.yml`; do not remove a live run's lock. For more diagnostic detail, use `pnpm dev -- status --json --config workflow.yml` (local output may contain run details).

When status shows `READY_TO_MERGE`, open the PR, inspect its diff and checks, and merge it yourself. Dev Orchestrator does not merge or deploy.

For more detail, see the [full README](../../README.md), [product scope](../PRODUCT.md), [architecture](../ARCHITECTURE.md) and [backlog](../BACKLOG.md).
