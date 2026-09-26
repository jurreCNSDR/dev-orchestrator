import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration suites spawn real git/node/tsx child processes and assert
    // on shutdown/lock-release timing with tight budgets (see withLock
    // SHUTDOWN_SETTLE_MS in src/runner.ts, covering the ~2s termination
    // sequence plus close/reap grace with headroom for loaded CI schedulers).
    // Uncapped file parallelism oversubscribes shared CI runners and caused
    // intermittent shutdown-confirmation failures across unrelated suites.
    // Keep at most half the CPUs busy so each worker retains scheduling
    // headroom. Do not raise without re-checking CI stability.
    maxWorkers: "50%",
  },
});
