import { describe, expect, test } from "vitest"

import { type BullmqArmName } from "../bullmqArm"
import {
  type CommitOrRollbackResult,
  type DuplicateKeyResult,
  type HeldOpenTransactionResult,
  type PlainQueueAddRollbackResult,
  type RelayCrashPoint,
  type RelayCrashResult,
  runCommitOrRollback,
  runDuplicateKey,
  runHeldOpenTransaction,
  runPlainQueueAddRollback,
  runRelayCrash
} from "../proofs/transactionalEnqueue"
import { type ArmName } from "../queueArm"

const SCENARIO_TIMEOUT_MS = 90_000

// Arms A and B reach the queue through the outbox, so a keyed duplicate leaves two published rows;
// arm C enqueues in the transaction and writes none.
const OUTBOX_ROWS_PER_DUPLICATE: Record<ArmName, number> = { A: 2, B: 2, C: 0 }

export const RELAY_CRASH_POINTS: RelayCrashPoint[] = ["afterClaim", "afterEnqueue"]

// Each test awaits its scenario, so a suite either runs the scenario inside the test or hands back
// one already running elsewhere.
export type TransactionalEnqueueScenarios = {
  commitOrRollback(arm: ArmName): Promise<CommitOrRollbackResult>
  heldOpenTransaction(arm: ArmName): Promise<HeldOpenTransactionResult>
  duplicateKey(arm: ArmName): Promise<DuplicateKeyResult>
  relayCrash(arm: BullmqArmName, crashPoint: RelayCrashPoint): Promise<RelayCrashResult>
  plainQueueAddRollback(arm: BullmqArmName): Promise<PlainQueueAddRollbackResult>
}

export const TRANSACTIONAL_ENQUEUE_SCENARIOS: TransactionalEnqueueScenarios = {
  commitOrRollback: (arm) => runCommitOrRollback(arm, 200),
  heldOpenTransaction: (arm) => runHeldOpenTransaction(arm, 2_000),
  duplicateKey: runDuplicateKey,
  relayCrash: runRelayCrash,
  plainQueueAddRollback: runPlainQueueAddRollback
}

export function toBullmqArms(arms: ArmName[]): BullmqArmName[] {
  return arms.filter((arm): arm is BullmqArmName => arm !== "C")
}

// Proof 1's tests for `arms`. `QUEUE_SPIKE_ARMS=C` selects no BullMQ arm, and Vitest fails a file
// whose suite holds no test, so the BullMQ-only groups run only when one is selected.
export function defineTransactionalEnqueueSuite(
  arms: ArmName[],
  scenarios: TransactionalEnqueueScenarios
): void {
  const bullmqArms = toBullmqArms(arms)
  const hasBullmqArms = bullmqArms.length > 0

  describe("commit or roll back with the business transaction", () => {
    test.each(arms)(
      "exactly the 100 committed of 200 business transactions run, once each, on arm %s",
      async (armName) => {
        const result = await scenarios.commitOrRollback(armName)

        expect(result.committedRowIds).toHaveLength(100)
        expect(result.rolledBackRowIds).toHaveLength(100)
        expect(result.persistedRowIds.toSorted()).toEqual(result.committedRowIds.toSorted())
        expect(result.handledRowIds.toSorted()).toEqual(result.committedRowIds.toSorted())
        expect(result.counts).toEqual({ completed: 100, total: 100 })
        expect(result.outboxRows.unpublished).toBe(0)
      },
      SCENARIO_TIMEOUT_MS
    )

    test.each(arms)(
      "no job starts while its business transaction is held open for 2 s on arm %s",
      async (armName) => {
        const result = await scenarios.heldOpenTransaction(armName)

        expect(result.handledWhileOpen).toBe(0)
        expect(result.handledAfterCommit).toBe(1)
        expect(result.msFromCommitToHandler).toBeGreaterThanOrEqual(0)
      },
      SCENARIO_TIMEOUT_MS
    )

    test.each(arms)(
      "two enqueues with one key in a committed transaction run once on arm %s",
      async (armName) => {
        const result = await scenarios.duplicateKey(armName)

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
        const result = await scenarios.relayCrash(arm, crashPoint)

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
        const result = await scenarios.plainQueueAddRollback(armName)

        expect(result.isBusinessRowPersisted).toBe(false)
        expect(result.jobsAfterRollback).toBe(1)
        expect(result.handledRowIds).toHaveLength(1)
      },
      SCENARIO_TIMEOUT_MS
    )
  })
}
