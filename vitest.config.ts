import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration suites spawn real git/node/tsx child processes and assert
    // on shutdown/lock-release timing with tight budgets (see withLock in
    // src/runner.ts: 2500ms settle race against a ~2s termination sequence).
    // Uncapped file parallelism oversubscribes shared CI runners and caused
    // intermittent shutdown-confirmation failures across unrelated suites.
    // Keep at most half the CPUs busy so each worker retains scheduling
    // headroom. Do not raise without re-checking CI stability.
    maxWorkers: "50%",
  },
});
