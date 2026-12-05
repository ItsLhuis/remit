import { defineConfig, mergeConfig } from "vitest/config"

import integrationConfig from "./vitest.integration.config"

// The job-queue spike's load runs, which take tens of minutes and so stay out of both
// `pnpm test` and `pnpm test:integration`: neither collects a `.load.ts` file. `mergeConfig`
// concatenates arrays, so the integration `include` is emptied first rather than extended; its
// environment, setup file and one-file-at-a-time run are kept, and the load files run one after
// another so they never compete for the database. The reporter is fixed because the numbers are the
// command's output, printed from tests that pass: Vitest picks its `minimal` reporter, which drops
// a passing test's console output, when it detects a coding agent running it.
export default mergeConfig(
  { ...integrationConfig, test: { ...integrationConfig.test, include: [] } },
  defineConfig({
    test: {
      include: ["tests/job-queue/**/*.load.ts"],
      reporters: ["default"],
      testTimeout: 60_000,
      hookTimeout: 1_800_000
    }
  })
)
