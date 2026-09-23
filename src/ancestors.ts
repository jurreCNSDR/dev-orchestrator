import { lstat } from "node:fs/promises";
import { dirname } from "node:path";

/** What went wrong at one ancestor; the caller phrases the message. */
export type AncestorProblem =
  /** `lstat` failed for a reason other than the component being absent. */
  | "unreadable"
  /** The component is a symlink, so the path can be redirected. */
  | "symlink"
  /** The component exists but is not a directory. */
  | "not-directory"
  /** The chain did not reach `stop` within the hop cap. */
  | "too-deep";

export interface AncestorWalkOptions {
  /** First directory inspected; the walk proceeds towards the filesystem root. */
  start: string;
  /** Directory where the walk terminates. */
  stop: string;
  /** Inspect `stop` itself before terminating, rather than stopping short of it. */
  inspectStop: boolean;
  /**
   * Treat an `lstat` failure other than ENOENT as fatal. When false every
   * unreadable component is skipped, which keeps a walk over a path that does
   * not exist yet from failing on components that are merely absent.
   */
  failOnUnreadable: boolean;
  /** Extra per-directory check (containment, say), run before `lstat`. */
  inspect?: (dir: string) => void;
  /** Reject the walk. Must not return. */
  fail: (problem: AncestorProblem, dir: string) => never;
}

/** Hop cap: a chain longer than this is pathological, so it fails closed. */
const MAX_ANCESTOR_DEPTH = 256;

/**
 * Walk an ancestor chain and prove every existing component is a real
 * directory rather than a symlink. Checking only the immediate parent misses
 * nested links (`docs/sub` pointing outside while `docs/sub/FILE` is absent,
 * or a symlinked worktree parent that would receive a checkout outside its
 * intended destination), so each caller's boundary check walks the whole
 * chain. This is the one implementation of that walk: the destination and
 * record-path checks differ only in where they stop, how tolerant they are of
 * unreadable components, and how they phrase the rejection.
 */
export async function walkAncestorsSymlinkFree(options: AncestorWalkOptions): Promise<void> {
  let dir = options.start;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth++) {
    if (!options.inspectStop && dir === options.stop) return;
    options.inspect?.(dir);
    let info;
    try {
      info = await lstat(dir);
    } catch (error) {
      if (options.failOnUnreadable && (error as NodeJS.ErrnoException).code !== "ENOENT") {
        options.fail("unreadable", dir);
      }
      if (options.inspectStop && dir === options.stop) return;
      dir = dirname(dir);
      continue;
    }
    if (info.isSymbolicLink()) options.fail("symlink", dir);
    if (!info.isDirectory()) options.fail("not-directory", dir);
    if (options.inspectStop && dir === options.stop) return;
    dir = dirname(dir);
  }
  options.fail("too-deep", dir);
}
