import { afterAll, beforeAll, expect } from "vitest"

import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"
import {
  defineScheduleAndCrashSuite,
  runScheduleAndCrashScenarios
} from "./support/suites/workerLifecycle"

let publicTablesBefore: string[] = []

beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()
})

afterAll(async () => {
  await dropSpikeSchemas()

  expect(await listSpikeSchemas()).toEqual([])
  expect(await listPublicTables()).toEqual(publicTablesBefore)
})

defineScheduleAndCrashSuite(runScheduleAndCrashScenarios)
