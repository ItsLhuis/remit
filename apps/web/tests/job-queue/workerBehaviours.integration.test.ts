import { afterAll, beforeAll, expect } from "vitest"

import { selectArms } from "./support/arms"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"
import {
  defineWorkerBehavioursSuite,
  WORKER_BEHAVIOUR_SCENARIOS
} from "./support/suites/workerBehaviours"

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

defineWorkerBehavioursSuite(selectArms(), WORKER_BEHAVIOUR_SCENARIOS)
