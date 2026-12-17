import { defineConfig } from "vitest/config";

// Deterministic and offline: one worker, no watch, no coverage, no network reporters.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    watch: false,
    pool: "forks",
    poolOptions: { forks: { singleFork: true } }
  }
});
