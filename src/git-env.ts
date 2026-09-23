/**
 * Single policy for Git repository-selection and configuration overrides.
 *
 * Split rationale: identity discovery must see on-disk reality (fully locked
 * configuration), while execution must preserve the operator's legitimate
 * identity and transport configuration (user.name/email, credential helpers)
 * but can never allow repository selection to deviate from the validated
 * root. Scrubbed variables are therefore removed in both profiles; the
 * execution profile additionally selects the validated worktree explicitly
 * on every invocation (the `--work-tree` global option outranks retained
 * `core.worktree` configuration, which `-c core.worktree` does not).
 */

const SCRUB_EXACT = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_NAMESPACE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_QUARANTINE_PATH"
] as const;

const SCRUB_PREFIXES = ["GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_"] as const;

/**
 * Exact scrub contract (repository selection only, not a sandbox): removes
 * the repository-selection/index/object overrides in SCRUB_EXACT, the
 * GIT_CONFIG_COUNT/GIT_CONFIG_PARAMETERS overrides, and the per-index
 * GIT_CONFIG_KEY / GIT_CONFIG_VALUE overrides. All other settings —
 * including GIT_CONFIG_GLOBAL/GIT_CONFIG_SYSTEM, operator identity
 * (user.name/email) and transport/credential configuration — are retained,
 * so retained configuration can still affect descendant Git behavior.
 */
function scrubRepositorySelection(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = { ...env };
  for (const key of SCRUB_EXACT) delete cleaned[key];
  for (const key of Object.keys(cleaned)) {
    if (SCRUB_PREFIXES.some((prefix) => key.startsWith(prefix))) delete cleaned[key];
  }
  return cleaned;
}

/**
 * Maximally locked environment for read-only identity discovery. Ignores
 * system/global configuration so discovery reports on-disk reality even
 * under retained hostile settings such as a global `core.worktree`.
 */
export function discoveryGitEnv(): NodeJS.ProcessEnv {
  return {
    ...scrubRepositorySelection(process.env),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_DISCOVERY_ACROSS_FILESYSTEM: "0"
  };
}

/**
 * Environment for orchestrator Git execution. Preserves operator identity
 * and transport configuration; repository selection is pinned per command
 * via {@link worktreePinArgs} instead.
 */
export function executionGitEnv(): NodeJS.ProcessEnv {
  return scrubRepositorySelection(process.env);
}

/**
 * Explicit worktree selection pinning the effective worktree to the validated
 * directory. The `--work-tree` global option outranks retained system, global
 * and local `core.worktree` configuration, so a conflicting setting elsewhere
 * cannot redirect the invocation. (`-c core.worktree=` does not provide this:
 * it loses to local configuration for worktree selection.)
 */
export function worktreePinArgs(worktree: string): string[] {
  return [`--work-tree=${worktree}`];
}
