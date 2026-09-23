/**
 * Single policy for Git repository-selection and configuration overrides.
 *
 * Split rationale: identity discovery must see on-disk reality (fully locked
 * configuration), while execution must preserve the operator's legitimate
 * identity and transport configuration (user.name/email, credential helpers)
 * but can never allow repository selection to deviate from the validated
 * root. Scrubbed variables are therefore removed in both profiles; the
 * execution profile additionally selects the validated worktree and Git
 * admin dir explicitly on every invocation (the `--work-tree` global option
 * outranks retained `core.worktree` configuration, and `--git-dir` binds
 * git-dir discovery; `-c core.worktree` provides neither).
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
 * via {@link repoPinArgs} instead.
 */
export function executionGitEnv(): NodeJS.ProcessEnv {
  return scrubRepositorySelection(process.env);
}

/**
 * Validated repository-selection binding for one orchestrator Git invocation.
 * Both values come from Git-authoritative identity at a validation instant
 * (never re-derived at use time): `worktree` is the canonical worktree top
 * level, `gitDir` its canonical Git admin dir.
 */
export interface GitPin {
  worktree: string;
  gitDir: string;
}

/**
 * Explicit repository selection pinning both the worktree and the Git admin
 * dir to validated values. `--work-tree` outranks retained system, global
 * and local `core.worktree` configuration; `--git-dir` additionally binds
 * Git-directory discovery, so a swapped `.git` pointer cannot redirect the
 * invocation into another repository. (`-c core.worktree=` provides neither:
 * it loses to local configuration for worktree selection and leaves git-dir
 * discovery to mutable metadata.)
 */
export function repoPinArgs(pin: GitPin): string[] {
  return [`--git-dir=${pin.gitDir}`, `--work-tree=${pin.worktree}`];
}
