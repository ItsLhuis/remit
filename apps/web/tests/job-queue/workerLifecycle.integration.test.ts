import { afterAll, beforeAll, expect } from "vitest"

import { runGracefulShutdown } from "./support/proofs/workerLifecycle"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"
import { defineGracefulShutdownSuite } from "./support/suites/workerLifecycle"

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

defineGracefulShutdownSuite(runGracefulShutdown)
