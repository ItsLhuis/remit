import { describe, expect, test } from "vitest"

import {
  type CommitOrRollbackResult,
  type DuplicateKeyResult,
  type HeldOpenTransactionResult,
  runCommitOrRollback,
  runDuplicateKey,
  runHeldOpenTransaction
} from "../proofs/transactionalEnqueue"

const SCENARIO_TIMEOUT_MS = 90_000

// Each test awaits its scenario, so a suite either runs the scenario inside the test or hands back
// one already running elsewhere.
export type TransactionalEnqueueScenarios = {
  commitOrRollback(): Promise<CommitOrRollbackResult>
  heldOpenTransaction(): Promise<HeldOpenTransactionResult>
  duplicateKey(): Promise<DuplicateKeyResult>
}

export const TRANSACTIONAL_ENQUEUE_SCENARIOS: TransactionalEnqueueScenarios = {
  commitOrRollback: () => runCommitOrRollback(200),
  heldOpenTransaction: () => runHeldOpenTransaction(2_000),
  duplicateKey: runDuplicateKey
}

export function defineTransactionalEnqueueSuite(scenarios: TransactionalEnqueueScenarios): void {
  describe("commit or roll back with the business transaction", () => {
    test(
      "exactly the 100 committed of 200 business transactions run, once each",
      async () => {
        const result = await scenarios.commitOrRollback()

        expect(result.committedRowIds).toHaveLength(100)
        expect(result.rolledBackRowIds).toHaveLength(100)
        expect(result.persistedRowIds.toSorted()).toEqual(result.committedRowIds.toSorted())
        expect(result.handledRowIds.toSorted()).toEqual(result.committedRowIds.toSorted())
        expect(result.counts).toEqual({ completed: 100, total: 100 })
      },
      SCENARIO_TIMEOUT_MS
    )

    test(
      "no job starts while its business transaction is held open for 2 s",
      async () => {
        const result = await scenarios.heldOpenTransaction()

        expect(result.handledWhileOpen).toBe(0)
        expect(result.handledAfterCommit).toBe(1)
        expect(result.msFromCommitToHandler).toBeGreaterThanOrEqual(0)
      },
      SCENARIO_TIMEOUT_MS
    )

    test(
      "two enqueues with one key in a committed transaction run once",
      async () => {
        const result = await scenarios.duplicateKey()

        expect(result.handledRowIds).toHaveLength(1)
        expect(result.counts).toEqual({ completed: 1, total: 1 })
      },
      SCENARIO_TIMEOUT_MS
    )
  })
}
