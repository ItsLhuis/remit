import { afterAll, beforeAll, expect } from "vitest"

import { selectArms } from "./support/arms"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"
import {
  defineGroupFairnessSuite,
  runIntegrationSizeGroupFairness
} from "./support/suites/groupFairness"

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

defineGroupFairnessSuite(selectArms(), runIntegrationSizeGroupFairness)
