/**
 * Single policy for Git repository-selection and configuration overrides.
 *
 * Split rationale: identity discovery must see on-disk reality (fully locked
 * configuration), while execution must preserve the operator's legitimate
 * identity and transport configuration (user.name/email, credential helpers)
 * but can never allow repository selection to deviate from the validated
 * root. Scrubbed variables are therefore removed in both profiles; the
 * execution profile additionally pins `core.worktree` to the intended
 * worktree on every invocation (`-c` outranks system/global/local config).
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
 * `-c` prefix pinning the effective worktree to the validated directory.
 * Command-line `-c` outranks system, global and local configuration, so a
 * retained `core.worktree` elsewhere cannot redirect the invocation.
 */
export function worktreePinArgs(worktree: string): string[] {
  return ["-c", `core.worktree=${worktree}`];
}
