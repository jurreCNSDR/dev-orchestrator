# Harness Integrations

## Decision

`dev-orchestrator` should be **plugin-native but not plugin-owned**.

The workflow/state/model-routing core remains a standalone service/CLI. Codex, Claude Code and OpenCode receive thin native integrations that expose the same core commands and status inside each environment.

```text
Codex plugin/skill ─┐
Claude Code plugin ─┼────→ dev-orchestrator core
OpenCode plugin ────┘             │
                                  ├─ workflow/state
                                  ├─ model budgets
                                  ├─ GitHub phone gate
                                  ├─ verification/review
                                  └─ harness/provider routing
```

## Why the core should not live inside one plugin

The orchestrator has responsibilities whose lifetime is larger than an interactive coding session:

- run overnight after the original coding UI is closed
- persist workflow state across crashes/restarts
- wait hours for owner input from GitHub
- route work between multiple harnesses/providers/local models
- keep a single authoritative retry/review/publication policy
- eventually manage multiple workers or machines

Putting those responsibilities inside a Codex, Claude Code or OpenCode plugin would couple workflow correctness and process lifetime to that host.

It would also make cross-harness routing awkward: an OpenCode plugin should not need to own a Claude Code process, and a Claude Code plugin should not be the source of truth for a Codex run.

## What the native plugins should do

Plugins are the **user experience and host adapter**, not the durable control plane.

Useful commands/features include:

```text
/orchestrator-next
/orchestrator-status
/orchestrator-resume
/orchestrator-stop
/orchestrator-open-pr
```

A plugin may also:

- surface the active issue and workflow state
- show the selected budget/model binding
- open the GitHub decision/PR
- start or attach to the local orchestrator service
- expose host-native notifications
- provide host-specific hooks/permissions
- register the host as an available execution harness

The plugin should call a stable CLI/local API rather than reimplement workflow logic.

## Core interface

The core should eventually expose both:

```text
dev-orchestrator run
dev-orchestrator resume
dev-orchestrator status
```

and a local/remote control API such as:

```text
POST /runs
POST /runs/:id/resume
POST /runs/:id/cancel
GET  /runs/:id
GET  /status
GET  /harnesses
```

The API becomes the stable boundary for native plugins, a later mobile UI and remote workers.

Do not build the HTTP service until the current CLI workflow is proven; design current state/types so the service can be added without changing workflow semantics.

## Codex integration

Current OpenAI plugins package reusable workflow instructions/skills and connected apps. A Codex-native integration can therefore provide a skill/plugin entry point for starting and inspecting the orchestrator while the standalone process remains authoritative.

A future local MCP/app bridge may expose orchestrator actions to Codex when that provides a better native experience.

Reference:

- https://help.openai.com/en/articles/20001256-plugins-in-chatgpt-and-codex

## Claude Code integration

Claude Code plugins can bundle skills, agents, hooks, MCP servers and related components. This makes Claude Code a good fit for a thin orchestrator plugin:

- skill/command to start or inspect a run
- hooks to surface status/notifications
- optional MCP server exposing the orchestrator control API
- Claude Code harness adapter for execution stages

Do not duplicate state/review policy in plugin hooks.

References:

- https://code.claude.com/docs/en/plugins
- https://code.claude.com/docs/en/plugins-reference
- https://code.claude.com/docs/en/hooks-guide

## OpenCode integration

OpenCode's plugin system can add tools, hooks, commands, agents and UI behavior, and plugins can be loaded globally or per-project. This makes it the richest initial target for a native management experience once multi-provider execution is introduced.

An OpenCode plugin should:

- expose orchestrator commands/status
- register OpenCode as a `CodingHarness`
- map `ModelInvocationProfile` to provider-qualified OpenCode model IDs
- leave workflow state/review/publication logic in the core

References:

- https://opencode.ai/v2/docs/plugins
- https://opencode.ai/v2/docs/build/plugins

## Packaging strategy

Keep one repository initially:

```text
dev-orchestrator/
  src/                 # core
  integrations/
    codex/              # later
    claude-code/        # later
    opencode/           # later
```

Only split packages/repositories when release/versioning requirements justify it.

A later package shape could be:

```text
@dev-orchestrator/core
@dev-orchestrator/codex
@dev-orchestrator/claude-code
@dev-orchestrator/opencode
```

## Recommended sequence

1. Prove the standalone Codex workflow on real ROI Calculator issues.
2. Stabilize core CLI/state contracts.
3. Add a lightweight OpenCode harness + plugin because it unlocks multi-provider/local model routing.
4. Add Claude Code plugin/harness for cross-model implementation/review experiments.
5. Add Codex plugin/skill as a native control surface over the existing core.
6. Add a daemon/control API when overnight/multi-machine operation becomes real.

This sequence optimizes for learning rather than packaging work.
