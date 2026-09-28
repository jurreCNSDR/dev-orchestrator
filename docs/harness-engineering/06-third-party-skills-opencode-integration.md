# Third-party skills: Trail of Bits → OpenCode → Dev Orchestrator

_Status: research note; not an architecture contract. Read [`README.md`](README.md), [`../../ARCHITECTURE.md`](../../ARCHITECTURE.md), [`../../PRODUCT.md`](../../PRODUCT.md), [`../../BACKLOG.md`](../../BACKLOG.md), and [`../../../AGENTS.md`](../../../AGENTS.md) first. If this note conflicts with those contracts, the contracts win until the owner explicitly changes them._

_Sequencing: finish v0.0.1 backlog (`#26`–`#34`, `#7` dogfood) before starting this work. The items below belong to the v0.0.4 multi-harness slice as planned tickets, not executable GitHub issues yet._

## 1. What `trailofbits/skills` is

**Source-backed finding** — https://github.com/trailofbits/skills:

- A Claude Code plugin **marketplace** (~40 plugins at time of writing) for security analysis, testing, and development workflows.
- Layout per plugin:
  ```text
  .claude-plugin/marketplace.json
  plugins/<plugin>/.claude-plugin/plugin.json
  plugins/<plugin>/skills/<skill>/SKILL.md
  plugins/<plugin>/skills/<skill>/scripts/…
  plugins/<plugin>/skills/<skill>/references/…
  plugins/<plugin>/skills/<skill>/workflows/…
  plugins/<plugin>/commands/<slash-command>.md
  plugins/<plugin>/agents/…
  ```
- Install is Claude/Codex-native (`/plugin marketplace add trailofbits/skills`, `codex plugin marketplace add trailofbits/skills`). There is **no OpenCode marketplace equivalent**.
- Example inspected: `plugins/static-analysis/skills/semgrep/SKILL.md` — 5-step scan (detect languages + Pro status → select mode/rulesets → hard approval gate → `scripts/run-scans.sh` → post-filter/merge/report), with principles such as mandatory `--metrics=off`, third-party rulesets required, and reporting `failed`/`skipped` rather than presenting partial scans as complete.
- License: **CC-BY-SA-4.0**. Vendored copies must retain attribution/license.

## 2. How OpenCode skills work

**Source-backed finding** — https://opencode.ai/docs/skills/ and https://opencode.ai/docs/plugins/:

- Skills are flat `SKILL.md` files, one folder per skill:
  ```text
  .opencode/skills/<name>/SKILL.md          # project (walks up to git worktree root)
  ~/.config/opencode/skills/<name>/SKILL.md # global
  .claude/skills/<name>/SKILL.md (+ ~/.claude/…)
  .agents/skills/<name>/SKILL.md (+ ~/.agents/…)
  ```
- Directory name must equal `name`, regex `^[a-z0-9]+(-[a-z0-9]+)*$`, 1–64 chars. `description` required, 1–1024 chars.
- Frontmatter honors **only** `name`, `description`, `license`, `compatibility`, `metadata`. All other fields are ignored.
- Loaded on-demand via the native `skill` tool (`skill({ name })`); the agent sees `<available_skills>` in the tool description.
- Access control is `opencode.json` `permission.skill` (`allow|deny|ask` with wildcards), per-agent overrides, or `tools.skill:false` to disable. This is separate from skill frontmatter.
- OpenCode **plugins** (`.opencode/plugins/*.ts`) are JS/TS event hooks and custom tools — **not** where skills go.

## 3. Import gaps (why ToB is not drop-in)

**Dev Orchestrator interpretation** from comparing the two formats:

1. **Flatten nesting:** `plugins/<plugin>/skills/<skill>/SKILL.md` → `skills/<skill>/SKILL.md`. A bulk copy of the repo will not discover.
2. **Frontmatter translation:** ToB `allowed-tools: Bash Read Glob AskUserQuestion TaskCreate …` is Claude-specific and ignored by OpenCode. Re-express as OpenCode permission profiles; do not assume tool parity.
3. **Slash commands / subagents have no equivalent:** `/static-analysis:semgrep-scan`-style workflows and `agents/*.md` must be re-invoked as `skill`-tool loads plus prompt text, not `/plugin` commands.
4. **Relative-path coupling:** `scripts/run-scans.sh`, `merge_sarif.py`, `references/rulesets.md`, `workflows/scan-workflow.md` assume the skill directory as base. Copying `SKILL.md` alone breaks execution. Vendor `SKILL.md + scripts/ + references/` together or rewrite paths.
5. **Interactive hard gates:** e.g. semgrep Step 3 (“present exact rulesets, wait for explicit yes via `AskUserQuestion`”). In orchestrated runs there is no interactive user. Map to GitHub owner-decision gates or the repo’s documented non-interactive workflow mode (invoking the scan with an explicit target is the opt-in) — never auto-approve silently.
6. **Dependencies become preflight:** `semgrep`, `uv`, `codeql`, `gh`, third-party ruleset clones, network access. The `--metrics=off` rule is both a ToB principle and a data-leak boundary worth preserving.
7. **Pilot allowlist vs. exclusions:** review/scan (`differential-review`, `static-analysis`/semgrep, `post-patch-validation`, `fp-check`, `vulnerability-triage-brocards`), supply-chain (`supply-chain-risk-auditor`), and `code-improver` guard ideas fit the TS control plane. Exclude smart-contract, mobile (`firebase-apk-scanner`), malware/RE (`yara-authoring`, `dwarf-expert`, `burpsuite-project-parser`), `culture-index`, `let-fate-decide`, `devcontainer-setup`, and C/Rust-only reviewers until a target repo demands them.

## 4. `code-improver` caution

**Dev Orchestrator interpretation:**

- `code-improver` is an “autonomous review-and-fix workflow with pluggable reviewer, findings ledger, escalation, and scope guard.”
- Adopted as-is it conflicts with orchestrator authority: the orchestrator owns state transitions, remediation budgets, scope boundaries, and SHA evidence (`src/runner.ts`, `src/harness.ts`, `src/prompts.ts`).
- **Candidate experiment only:** import its scope-guard/findings-ledger checklist ideas into the bounded `remediate` prompt. Do not grant it an open-ended write loop; `FOLLOW_UP` findings never authorize implementation and only `BLOCKER`/`DEFECT` authorize remediation.

## 5. Integration direction (v0.0.4 slice)

**Dev Orchestrator interpretation** — consistent with `BACKLOG.md` v0.0.4 (“add OpenCode alongside Codex, not replace Codex”):

- Keep `CodingHarness` (`src/harness.ts`) as the durable orchestration boundary. OpenCode is an adapter under it; no second workflow engine.
- Core delivery problem: orchestrated sessions run in **isolated target-repo worktrees** and cannot auto-discover dev-orchestrator repo skills. This is the same reason `reviewPrompt()` inlines the existing `.opencode/skills/` + `.agents/skills/` review twins today (`independent-review`, `adversarial-security-review`).
- Recommended hybrid:
  - **(A) Prompt compilation (pilot):** vendor trimmed skill prose into `src/prompts.ts` builders. Works on Codex now and the OpenCode adapter later; preserves SHA evidence, read-only/write boundaries, and Zod as authoritative validator.
  - **(C) Deterministic wrappers:** extract tool parts (semgrep scan + SARIF merge, supply-chain audit commands) as bounded orchestrator-owned verification commands with existing timeout/output caps, cited as evidence rather than model narrative.
  - **(B) Native skill-file injection:** copy flattened `skills/<name>/` into each worktree or global config so the `skill` tool loads them. Only behind a flag after stage-scoped sessions, permission profiles, and isolation validation prove it preserves review independence and the unattended-execution safety contract.
- Preserved invariants: state transitions in the orchestrator; read-only plan/review; worktree-only implement/remediate writes; exact-SHA verification/review evidence with invalidation on change; reviewers find scope but do not create it; no provider concepts in workflow semantics; Zod authoritative over any harness JSON schema.
- Effort context from `BACKLOG.md`: PoC ~0.5–1 day, functional adapter ~2–3 days, production-quality alongside Codex ~3–6 days, isolation hardening + dogfooding ~1–2 weeks.

## 6. Suggested phase order (for backlog promotion, not execution)

```text
finish v0.0.1 (#26–#34, #7 dogfood)
  ↓
bounded GitHub issues for: harness factory + conformance tests;
prompt-compiled review/scan pilot; supply-chain deterministic pilot
  ↓
OpenCode adapter behind default Codex (stage-scoped sessions,
permission profiles, model-binding generalization, cancellation,
telemetry, harness-dependent preflight)
  ↓
prompt-compiled ToB integration (review + fp-check/triage hygiene,
semgrep/supply-chain as cited evidence, code-improver guard only)
  ↓
isolation validation + Codex-vs-OpenCode dogfood before default flip
```

## 7. Risks carried into backlog items

- Bulk-importing all ~40 plugins breaks v0.0.1 scope discipline; enforce the §3 allowlist in the first issues.
- Interactive `AskUserQuestion` gates mapped incorrectly become silent auto-approval or deadlocks; every gated skill needs an explicit owner-gate or pre-approved non-interactive mapping.
- Treating OpenCode permissions as equivalent to Codex `read-only` / `workspace-write` sandbox modes without validation breaks the unattended-execution safety contract.
- Vendored skill text must respect `payloadLimits.promptBytes` and durable string ceilings; truncate with markers or block fail-closed per existing payload policy.
