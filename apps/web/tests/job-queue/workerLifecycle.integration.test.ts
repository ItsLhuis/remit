import { afterAll, beforeAll, expect } from "vitest"

import { selectArms } from "./support/arms"
import { type ArmName } from "./support/queueArm"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"
import {
  defineWorkerLifecycleSuite,
  runWorkerLifecycleScenarios,
  SCENARIOS_TIMEOUT_MS,
  type WorkerLifecycleResults
} from "./support/suites/workerLifecycle"

const scenarioRuns = new Map<ArmName, Promise<WorkerLifecycleResults>>()

let publicTablesBefore: string[] = []

// The arms run at once, each its scenarios in turn, since the live schedule waits out real minutes;
// arms never share a queue or a relay. A run's rejection is handled here and surfaced by
// the arm's own `beforeAll`, so one failing arm neither hides nor aborts the others.
beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()

  for (const armName of selectArms()) {
    const run = runWorkerLifecycleScenarios(armName)

    run.catch(() => {})
    scenarioRuns.set(armName, run)
  }
})

afterAll(async () => {
  await Promise.allSettled(scenarioRuns.values())
  await dropSpikeSchemas()

  expect(await listSpikeSchemas()).toEqual([])
  expect(await listPublicTables()).toEqual(publicTablesBefore)
}, SCENARIOS_TIMEOUT_MS)

defineWorkerLifecycleSuite(selectArms(), (armName) => scenarioRuns.get(armName))
