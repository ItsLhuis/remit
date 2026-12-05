import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

import { inArray } from "drizzle-orm"

import { vi } from "vitest"

import { database } from "@/tests/integration/database"

import { createPgBossArm } from "../pgBossArm"
import {
  type BusinessTransaction,
  type JobCounts,
  type JobHandler,
  type QueueArm
} from "../queueArm"
import { businessRows, type JobData } from "../spikeSchemas"

const SETTLE_TIMEOUT_MS = 30_000
const WAIT_INTERVAL_MS = 50
const WORKER_CONCURRENCY = 10
const TRANSACTION_CONCURRENCY = 5

export type CommitOrRollbackResult = {
  committedRowIds: string[]
  rolledBackRowIds: string[]
  persistedRowIds: string[]
  handledRowIds: string[]
  counts: JobCounts
}

export type HeldOpenTransactionResult = {
  handledWhileOpen: number
  handledAfterCommit: number
  msFromCommitToHandler: number
}

export type DuplicateKeyResult = {
  handledRowIds: string[]
  counts: JobCounts
}

type TransactionOutcome = {
  businessRowId: string
  isCommitted: boolean
}

type EnqueueInTransaction = (
  transaction: BusinessTransaction,
  businessRowId: string
) => Promise<void>

type HandledJob = {
  businessRowId: string
  startedAt: number
}

class RollbackRequested extends Error {}

// Half the transactions throw after their enqueue, interleaved with the half that commit, so a
// rolled-back enqueue shares the worker fetches of committed ones.
export async function runCommitOrRollback(transactions: number): Promise<CommitOrRollbackResult> {
  const queue = "commit-or-rollback"
  const arm = createPgBossArm()
  const handled: HandledJob[] = []

  await arm.start()

  try {
    await arm.work(queue, recordInto(handled), { concurrency: WORKER_CONCURRENCY })

    const outcomes = await mapWithConcurrency(transactions, TRANSACTION_CONCURRENCY, (index) =>
      runBusinessTransaction(enqueueThrough(arm, queue), { rollsBack: index % 2 === 1 })
    )
    const committedRowIds = outcomes
      .filter((outcome) => outcome.isCommitted)
      .map((outcome) => outcome.businessRowId)
    const rolledBackRowIds = outcomes
      .filter((outcome) => !outcome.isCommitted)
      .map((outcome) => outcome.businessRowId)

    await waitUntilSettled(arm, queue, handled, committedRowIds)

    return {
      committedRowIds,
      rolledBackRowIds,
      persistedRowIds: await listPersistedRowIds(outcomes.map((outcome) => outcome.businessRowId)),
      handledRowIds: handled.map((job) => job.businessRowId),
      counts: await arm.countJobs(queue)
    }
  } finally {
    await arm.stop()
  }
}

// The worker is already fetching when the transaction opens, so a job visible before the commit
// would run during the hold.
export async function runHeldOpenTransaction(holdMs: number): Promise<HeldOpenTransactionResult> {
  const queue = "held-open"
  const arm = createPgBossArm()
  const handled: HandledJob[] = []
  let handledWhileOpen = -1

  await arm.start()

  try {
    await arm.work(queue, recordInto(handled), { concurrency: WORKER_CONCURRENCY })

    const { businessRowId } = await runBusinessTransaction(
      async (transaction, rowId) => {
        await arm.enqueue(transaction, queue, { businessRowId: rowId })
        await delay(holdMs)
        handledWhileOpen = handled.length
      },
      { rollsBack: false }
    )
    const committedAt = performance.now()

    await waitUntilSettled(arm, queue, handled, [businessRowId])

    const runs = handled.filter((job) => job.businessRowId === businessRowId)

    return {
      handledWhileOpen,
      handledAfterCommit: runs.length,
      msFromCommitToHandler: Math.round((runs[0]?.startedAt ?? Number.NaN) - committedAt)
    }
  } finally {
    await arm.stop()
  }
}

export async function runDuplicateKey(): Promise<DuplicateKeyResult> {
  const queue = "duplicate-key"
  const arm = createPgBossArm()
  const handled: HandledJob[] = []

  await arm.start()

  try {
    await arm.work(queue, recordInto(handled), { concurrency: WORKER_CONCURRENCY })

    const { businessRowId } = await runBusinessTransaction(
      async (transaction, rowId) => {
        const key = `duplicate-key-${rowId}`

        await arm.enqueue(transaction, queue, { businessRowId: rowId }, { key })
        await arm.enqueue(transaction, queue, { businessRowId: rowId }, { key })
      },
      { rollsBack: false }
    )

    await waitUntilSettled(arm, queue, handled, [businessRowId])

    return {
      handledRowIds: handled.map((job) => job.businessRowId),
      counts: await arm.countJobs(queue)
    }
  } finally {
    await arm.stop()
  }
}

async function runBusinessTransaction(
  enqueue: EnqueueInTransaction,
  { rollsBack }: { rollsBack: boolean }
): Promise<TransactionOutcome> {
  let businessRowId = ""

  try {
    await database.transaction(async (transaction) => {
      const [row] = await transaction
        .insert(businessRows)
        .values({ label: "transactional enqueue" })
        .returning({ id: businessRows.id })

      if (!row) throw new Error("The business row was not inserted")

      businessRowId = row.id
      await enqueue(transaction, row.id)

      if (rollsBack) throw new RollbackRequested("The business transaction rolls back")
    })
  } catch (error) {
    if (!(error instanceof RollbackRequested)) throw error

    return { businessRowId, isCommitted: false }
  }

  return { businessRowId, isCommitted: true }
}

function enqueueThrough(arm: QueueArm, queue: string): EnqueueInTransaction {
  return (transaction, businessRowId) => arm.enqueue(transaction, queue, { businessRowId })
}

function recordInto(handled: HandledJob[]): JobHandler {
  return async (job) => recordRun(handled, job.data)
}

function recordRun(handled: HandledJob[], data: JobData): void {
  const businessRowId = data.businessRowId

  if (typeof businessRowId !== "string") throw new Error("A job arrived without a business row id")

  handled.push({ businessRowId, startedAt: performance.now() })
}

async function waitUntilHandled(handled: HandledJob[], businessRowIds: string[]): Promise<void> {
  await vi.waitFor(
    () => {
      const handledRowIds = new Set(handled.map((job) => job.businessRowId))
      const missing = businessRowIds.filter((id) => !handledRowIds.has(id))

      if (missing.length > 0) throw new Error(`${missing.length} job(s) have not run yet`)
    },
    { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
  )
}

// Settled means every committed row's job ran and pg-boss reports at least that many jobs
// completed. Every job was sent by a transaction that has already committed or rolled back, so the
// counts read next are final.
async function waitUntilSettled(
  arm: QueueArm,
  queue: string,
  handled: HandledJob[],
  committedRowIds: string[]
): Promise<void> {
  await waitUntilHandled(handled, committedRowIds)
  await vi.waitFor(
    async () => {
      const counts = await arm.countJobs(queue)

      if (counts.completed < committedRowIds.length) throw new Error(`${queue} has not settled`)
    },
    { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
  )
}

async function listPersistedRowIds(businessRowIds: string[]): Promise<string[]> {
  if (businessRowIds.length === 0) return []

  const rows = await database
    .select({ id: businessRows.id })
    .from(businessRows)
    .where(inArray(businessRows.id, businessRowIds))

  return rows.map((row) => row.id)
}

async function mapWithConcurrency<T>(
  count: number,
  concurrency: number,
  task: (index: number) => Promise<T>
): Promise<T[]> {
  const results: { index: number; value: T }[] = []
  let next = 0

  async function runLane(): Promise<void> {
    while (next < count) {
      const index = next

      next += 1
      results.push({ index, value: await task(index) })
    }
  }

  await Promise.all(Array.from({ length: concurrency }, runLane))

  return results.sort((left, right) => left.index - right.index).map((result) => result.value)
}
