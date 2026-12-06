import { afterAll, beforeAll, expect, test } from "vitest"

import {
  OBSERVATION_MS,
  OCCURRENCE_INTERVAL_MS,
  runSecondPrecisionSchedule
} from "./support/proofs/secondPrecisionSchedule"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"

const SCENARIO_TIMEOUT_MS = OBSERVATION_MS + 30_000

const MINIMUM_JOBS = 3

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

// A job does not record the occurrence it was sent for, so each is read as the latest occurrence at
// or before its creation: the per-second evaluation sends an occurrence within about a second of
// it, well inside the 5 s between two of them. One job per occurrence is then the run of
// consecutive occurrences starting at the first one after the schedule was written, with no repeat
// and no gap.
test(
  `a second-precision schedule sends one job for every 5-second occurrence, at least ${MINIMUM_JOBS} in ${OBSERVATION_MS / 1_000} s`,
  async () => {
    const { registeredAt, jobsCreatedAt } = await runSecondPrecisionSchedule()

    const occurrences = jobsCreatedAt.map(
      (createdAt) => Math.floor(createdAt / OCCURRENCE_INTERVAL_MS) * OCCURRENCE_INTERVAL_MS
    )
    const firstOccurrence =
      Math.floor(registeredAt / OCCURRENCE_INTERVAL_MS) * OCCURRENCE_INTERVAL_MS +
      OCCURRENCE_INTERVAL_MS
    const expected = occurrences.map((_, index) => firstOccurrence + index * OCCURRENCE_INTERVAL_MS)

    expect(occurrences.length).toBeGreaterThanOrEqual(MINIMUM_JOBS)
    expect(occurrences, JSON.stringify({ registeredAt, jobsCreatedAt })).toEqual(expected)
  },
  SCENARIO_TIMEOUT_MS
)
