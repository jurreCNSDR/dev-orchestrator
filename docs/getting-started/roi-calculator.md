# Run Dev Orchestrator against ROI Calculator (Jurre's checkout)

This is the concrete companion to the [general quickstart](quickstart.md). It uses the existing ROI Calculator checkout at `/Users/jurre/Documents/VScode/roi-calculator` and runs **one issue at a time**. Run the orchestrator commands from `/Users/jurre/Documents/VScode/dev-orchestrator`, not inside ROI Calculator.

## 1. Prepare the tools and credentials

ROI Calculator needs **Node.js 22.13 or newer** and **pnpm 9.15.9**; Dev Orchestrator needs Node.js 20+ and **pnpm 10.15.1**. Corepack reads each repository's `packageManager` when you run pnpm from that directory. Codex must be installed and authenticated, Git must be able to push to `https://github.com/jurreCNSDR/roi-calculator.git`, and your GitHub login must be able to work with issues and PRs.

In the Dev Orchestrator directory:

```bash
cd /Users/jurre/Documents/VScode/dev-orchestrator
node --version
corepack enable
pnpm install --frozen-lockfile
pnpm lint && pnpm typecheck && pnpm test && pnpm build
codex --version
gh auth status # optional
```

Set `GITHUB_TOKEN` from your private credential manager to a fine-grained token scoped only to ROI Calculator, with the permissions in the [general quickstart](quickstart.md#2-install-dev-orchestrator). Do not use a broad `gh auth token` for the orchestrator or add tokens or ROI Calculator's `.env.local` to the workflow file or Git. Supply the token again in each new terminal session. Git push still needs your configured credential helper or SSH authentication.

## 2. Check the ROI Calculator checkout

```bash
cd /Users/jurre/Documents/VScode/roi-calculator
git status --short
git branch --show-current
git fetch origin main
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm db:up
```

The branch is currently `main`; `docs/BACKLOG.md` and `docs/CHANGELOG.md` exist. **`git status --short` must print nothing** before a new run. At the time this guide was written, this checkout had an untracked `CLAUDE.md`; inspect it and decide whether to retain/commit/move it before running. Do not discard it blindly. Also check GitHub for any existing PR for your chosen issue; preflight blocks likely duplicates.

ROI Calculator's `pnpm test` runs Node tests **and Playwright browser tests**. `pnpm db:up` needs Docker running and starts its local PostgreSQL service; keep port 3100 free for Playwright. These commands use local development/test resources, not production. Confirm the required test setup in `/Users/jurre/Documents/VScode/roi-calculator/README.md`. Run its validation commands manually from ROI Calculator first if unsure. The orchestrator creates an isolated sibling worktree; it does not copy ignored files such as `node_modules` or `.env.local` from the base checkout. If checks in the worktree cannot start because dependencies are missing, inspect the worktree shown by `status`, install there with `pnpm install --frozen-lockfile`, and follow the reported handoff. Never copy secrets blindly or weaken checks to get a pass. The example config has a 120-second per-command limit; if the real test suite needs longer, adjust `commandLimits.timeoutMs` in your local config within its supported bounds rather than dropping tests.

## 3. Configure the orchestrator

Return to Dev Orchestrator and copy the example:

```bash
cd /Users/jurre/Documents/VScode/dev-orchestrator
cp workflow.example.yml workflow.yml
```

Edit the top of `workflow.yml` to read:

```yaml
repository: jurreCNSDR/roi-calculator
repositoryPath: /Users/jurre/Documents/VScode/roi-calculator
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

These four scripts exist in ROI Calculator. Keep the rest of `workflow.example.yml` as copied; it includes Codex and GitHub preflight. **Check the model bindings in `modelPolicy` against models actually available to your Codex account before running.** The config is personal and Git-ignored; state lives locally in Dev Orchestrator's `.dev-orchestrator/` folder.

## 4. Choose and run a real issue

Open ROI Calculator's `docs/BACKLOG.md` and the GitHub issue before starting. For example, `#11` is currently an unchecked backlog item; use it **only if its issue is open, its dependencies are satisfied and its policy/requirements are appropriate**. Replace `11` everywhere below if you pick a different issue. For the first dogfood run, prefer an eligible low/normal-risk issue rather than assuming the first unchecked billing task (`#8`) is a safe starter.

```bash
pnpm dev -- policy 11 --config workflow.yml
```

Check that the displayed repository is ROI Calculator and read the effective policy. If the issue lacks clear acceptance criteria, preview a rewrite and approve the GitHub update only if it is right:

```bash
pnpm dev -- refine 11 --config workflow.yml
```

Then run the chosen issue:

```bash
pnpm dev -- run 11 --watch --config workflow.yml
```

Keep that terminal running if you want it to wait for owner decisions. If it asks a question on the GitHub issue, reply from the **configured decider account (`decisionOwner`, defaulting to the repository owner)** with `/decision <your answer>`. The implementation happens in a separate worktree; the original ROI Calculator checkout is the clean base, not the implementation workspace.

If you deliberately want the first unchecked backlog issue instead of an explicit number, use `pnpm dev -- run --backlog --watch --config workflow.yml`. This selects **one** issue; it does not run the backlog unattended.

## 5. Inspect status and the PR

From the Dev Orchestrator directory:

```bash
pnpm dev -- status --config workflow.yml
```

If the terminal stopped or the run is waiting, resolve the action shown in status and continue when safe:

```bash
pnpm dev -- resume --config workflow.yml
```

`BLOCKED` is an intentional handoff: read the reason and do not start a second run or reset state to bypass it. A stale lock can be removed with `pnpm dev -- recover-lock --confirm --config workflow.yml` **only after** checking its PID and descendants have exited. At `READY_TO_MERGE`, inspect the PR diff, evidence and CI and merge manually. Dev Orchestrator never merges or deploys for you.
