import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { selectArms } from "./support/arms"
import { type BullmqArmName } from "./support/bullmqArm"
import {
  type RelayCrashPoint,
  runCommitOrRollback,
  runDuplicateKey,
  runHeldOpenTransaction,
  runPlainQueueAddRollback,
  runRelayCrash
} from "./support/proofs/transactionalEnqueue"
import { type ArmName } from "./support/queueArm"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"

const SCENARIO_TIMEOUT_MS = 90_000

// Arms A and B reach the queue through the outbox, so a keyed duplicate leaves two published rows;
// arm C enqueues in the transaction and writes none.
const OUTBOX_ROWS_PER_DUPLICATE: Record<ArmName, number> = { A: 2, B: 2, C: 0 }

const RELAY_CRASH_POINTS: RelayCrashPoint[] = ["afterClaim", "afterEnqueue"]

const bullmqArms = selectArms().filter((arm): arm is BullmqArmName => arm !== "C")

// `QUEUE_SPIKE_ARMS=C` selects no BullMQ arm, and Vitest fails a file whose suite holds no test.
const hasBullmqArms = bullmqArms.length > 0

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

describe("commit or roll back with the business transaction", () => {
  test.each(selectArms())(
    "exactly the 100 committed of 200 business transactions run, once each, on arm %s",
    async (armName) => {
      const result = await runCommitOrRollback(armName, 200)

      expect(result.committedRowIds).toHaveLength(100)
      expect(result.rolledBackRowIds).toHaveLength(100)
      expect(result.persistedRowIds.toSorted()).toEqual(result.committedRowIds.toSorted())
      expect(result.handledRowIds.toSorted()).toEqual(result.committedRowIds.toSorted())
      expect(result.counts).toEqual({ completed: 100, total: 100 })
      expect(result.outboxRows.unpublished).toBe(0)
    },
    SCENARIO_TIMEOUT_MS
  )

  test.each(selectArms())(
    "no job starts while its business transaction is held open for 2 s on arm %s",
    async (armName) => {
      const result = await runHeldOpenTransaction(armName, 2_000)

      expect(result.handledWhileOpen).toBe(0)
      expect(result.handledAfterCommit).toBe(1)
      expect(result.msFromCommitToHandler).toBeGreaterThanOrEqual(0)
    },
    SCENARIO_TIMEOUT_MS
  )

  test.each(selectArms())(
    "two enqueues with one key in a committed transaction run once on arm %s",
    async (armName) => {
      const result = await runDuplicateKey(armName)

      expect(result.handledRowIds).toHaveLength(1)
      expect(result.counts).toEqual({ completed: 1, total: 1 })
      expect(result.outboxRows).toEqual({
        published: OUTBOX_ROWS_PER_DUPLICATE[armName],
        unpublished: 0
      })
    },
    SCENARIO_TIMEOUT_MS
  )
})

describe.runIf(hasBullmqArms)("relay crash", () => {
  test.each(
    bullmqArms.flatMap((arm) => RELAY_CRASH_POINTS.map((crashPoint) => ({ arm, crashPoint })))
  )(
    "a relay stopped $crashPoint and restarted leaves exactly one run on arm $arm",
    async ({ arm, crashPoint }) => {
      const result = await runRelayCrash(arm, crashPoint)

      expect(result.claimedRows).toBe(1)
      expect(result.handledBeforeRestart).toBe(crashPoint === "afterEnqueue" ? 1 : 0)
      expect(result.handledRowIds).toHaveLength(1)
      expect(result.counts).toEqual({ completed: 1, total: 1 })
      expect(result.outboxRows).toEqual({ published: 1, unpublished: 0 })
    },
    SCENARIO_TIMEOUT_MS
  )
})

describe.runIf(hasBullmqArms)("C11-2 re-check", () => {
  test.each(bullmqArms)(
    "records C11-2: a plain BullMQ Queue.add survives the rolled-back transaction and runs on arm %s",
    async (armName) => {
      const result = await runPlainQueueAddRollback(armName)

      expect(result.isBusinessRowPersisted).toBe(false)
      expect(result.jobsAfterRollback).toBe(1)
      expect(result.handledRowIds).toHaveLength(1)
    },
    SCENARIO_TIMEOUT_MS
  )
})
