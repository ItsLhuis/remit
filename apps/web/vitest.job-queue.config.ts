import { defineConfig, mergeConfig } from "vitest/config"

import integrationConfig from "./vitest.integration.config"

// The pg-boss guard's slow proofs (schedules, crash redelivery, the runs without Redis and the
// timings under load), which take about twenty minutes and so stay out of both `pnpm test` and
// `pnpm test:integration`: neither collects a `.slow.ts` file. `mergeConfig` concatenates arrays, so
// the integration `include` is emptied first rather than extended; its environment, setup file and
// one-file-at-a-time run are kept, so the files never compete for the database. The reporter is
// fixed because the timings are the command's output, printed from tests that pass: Vitest picks its
// `minimal` reporter, which drops a passing test's console output, when it detects a coding agent
// running it.
export default mergeConfig(
  { ...integrationConfig, test: { ...integrationConfig.test, include: [] } },
  defineConfig({
    test: {
      include: ["tests/job-queue/**/*.slow.ts"],
      reporters: ["default"],
      testTimeout: 60_000,
      hookTimeout: 1_800_000
    }
  })
)
