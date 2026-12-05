import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

import { and, eq, inArray } from "drizzle-orm"

import { vi } from "vitest"

import { database } from "@/tests/integration/database"

import { createArm } from "../arms"
import { type BullmqArmName, createBullmqArm, createBullmqBackend, toQueueName } from "../bullmqArm"
import { claimOutboxRows, createOutboxRelay, type OutboxRelay } from "../outboxRelay"
import {
  type ArmName,
  type BusinessTransaction,
  failOnRecordedErrors,
  type JobCounts,
  type JobHandler,
  type QueueArm
} from "../queueArm"
import { businessRows, type JobData, outbox } from "../spikeSchemas"

const SETTLE_TIMEOUT_MS = 30_000
const WAIT_INTERVAL_MS = 50
const WORKER_CONCURRENCY = 10
const TRANSACTION_CONCURRENCY = 5

// Nothing tells a restarted relay that the claimer before it died, so a row claimed by a crashed
// relay waits out its lease. Two seconds keeps that wait inside a test while staying longer than
// any claim-to-publish step the relay takes here.
const CRASHED_CLAIM_LEASE_SECONDS = 2

export type RelayCrashPoint = "afterClaim" | "afterEnqueue"

export type OutboxRowCounts = {
  published: number
  unpublished: number
}

export type CommitOrRollbackResult = {
  committedRowIds: string[]
  rolledBackRowIds: string[]
  persistedRowIds: string[]
  handledRowIds: string[]
  counts: JobCounts
  outboxRows: OutboxRowCounts
}

export type HeldOpenTransactionResult = {
  handledWhileOpen: number
  handledAfterCommit: number
  msFromCommitToHandler: number
}

export type DuplicateKeyResult = {
  handledRowIds: string[]
  counts: JobCounts
  outboxRows: OutboxRowCounts
}

export type RelayCrashResult = {
  claimedRows: number
  handledBeforeRestart: number
  handledRowIds: string[]
  counts: JobCounts
  outboxRows: OutboxRowCounts
}

export type PlainQueueAddRollbackResult = {
  isBusinessRowPersisted: boolean
  jobsAfterRollback: number
  handledRowIds: string[]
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
// rolled-back enqueue shares the relay passes and worker fetches of committed ones.
export async function runCommitOrRollback(
  armName: ArmName,
  transactions: number
): Promise<CommitOrRollbackResult> {
  const queue = "commit-or-rollback"
  const arm = createArm(armName)
  const handled: HandledJob[] = []

  await arm.start()

  try {
    await arm.work(queue, recordInto(handled), { concurrency: WORKER_CONCURRENCY })

    const outcomes = await mapWithConcurrency(transactions, TRANSACTION_CONCURRENCY, (index) =>
      runBusinessTransaction(arm.name, enqueueThrough(arm, queue), { rollsBack: index % 2 === 1 })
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
      counts: await arm.countJobs(queue),
      outboxRows: await countOutboxRows(arm.name, queue)
    }
  } finally {
    await arm.stop()
  }
}

// The worker is already fetching when the transaction opens, so a job visible before the commit
// would run during the hold.
export async function runHeldOpenTransaction(
  armName: ArmName,
  holdMs: number
): Promise<HeldOpenTransactionResult> {
  const queue = "held-open"
  const arm = createArm(armName)
  const handled: HandledJob[] = []
  let handledWhileOpen = -1

  await arm.start()

  try {
    await arm.work(queue, recordInto(handled), { concurrency: WORKER_CONCURRENCY })

    const { businessRowId } = await runBusinessTransaction(
      arm.name,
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

// Both enqueues carry one key inside one committed transaction; on arms A and B both outbox rows
// are published, so the collapse happens in the queue rather than in the outbox.
export async function runDuplicateKey(armName: ArmName): Promise<DuplicateKeyResult> {
  const queue = "duplicate-key"
  const arm = createArm(armName)
  const handled: HandledJob[] = []

  await arm.start()

  try {
    await arm.work(queue, recordInto(handled), { concurrency: WORKER_CONCURRENCY })

    const { businessRowId } = await runBusinessTransaction(
      arm.name,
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
      counts: await arm.countJobs(queue),
      outboxRows: await countOutboxRows(arm.name, queue)
    }
  } finally {
    await arm.stop()
  }
}

// The relay's steps run by hand up to the crash point, then a fresh relay starts as a restarted
// process would. `afterClaim` leaves a claimed row nobody enqueued; `afterEnqueue` leaves a row
// whose job already ran but that was never marked published, so the restart publishes it again.
export async function runRelayCrash(
  armName: BullmqArmName,
  crashPoint: RelayCrashPoint
): Promise<RelayCrashResult> {
  const queue = `relay-crash-${crashPoint === "afterClaim" ? "after-claim" : "after-enqueue"}`
  const arm = createBullmqArm(armName, { startsRelay: false })
  const handled: HandledJob[] = []
  let restartedRelay: OutboxRelay | null = null

  await arm.start()

  try {
    await arm.work(queue, recordInto(handled), { concurrency: 1 })

    const { businessRowId } = await runBusinessTransaction(arm.name, enqueueThrough(arm, queue), {
      rollsBack: false
    })
    const claimed = await claimOutboxRows(arm.name, 100, CRASHED_CLAIM_LEASE_SECONDS)

    if (crashPoint === "afterEnqueue") {
      for (const row of claimed) {
        await arm.publishOutboxRow(row)
      }

      await waitUntilHandled(handled, [businessRowId])
    }

    const handledBeforeRestart = handled.length

    restartedRelay = createOutboxRelay(arm.name, arm.publishOutboxRow)
    await restartedRelay.start()
    await waitUntilSettled(arm, queue, handled, [businessRowId])

    return {
      claimedRows: claimed.length,
      handledBeforeRestart,
      handledRowIds: handled.map((job) => job.businessRowId),
      counts: await arm.countJobs(queue),
      outboxRows: await countOutboxRows(arm.name, queue)
    }
  } finally {
    await restartedRelay?.stop()
    await arm.stop()
  }
}

// C11-2: BullMQ's add goes over its own Redis or `pg.Pool` connection, never the business
// transaction's, so it cannot be rolled back with it. The add has resolved before the transaction
// throws, so the count read after the rollback is final; when it is above zero the worker is given
// the job to show it runs.
export async function runPlainQueueAddRollback(
  armName: BullmqArmName
): Promise<PlainQueueAddRollbackResult> {
  const queueName = toQueueName("plain-add-rollback")
  const errors: unknown[] = []
  const backend = createBullmqBackend(armName, errors)
  const handled: HandledJob[] = []

  await backend.prepare()

  const worker = backend.openWorker(queueName, async (job) => recordRun(handled, job.data), 1)

  try {
    await worker.waitUntilReady()

    const queue = await backend.openQueue(queueName)
    const { businessRowId } = await runBusinessTransaction(
      armName,
      async (_transaction, rowId) => {
        await queue.add("plain-add", { businessRowId: rowId })
      },
      { rollsBack: true }
    )
    const counts = await queue.getJobCounts()
    const jobsAfterRollback = Object.values(counts).reduce((sum, count) => sum + count, 0)

    if (jobsAfterRollback > 0) await waitUntilHandled(handled, [businessRowId])

    return {
      isBusinessRowPersisted: (await listPersistedRowIds([businessRowId])).length > 0,
      jobsAfterRollback,
      handledRowIds: handled.map((job) => job.businessRowId)
    }
  } finally {
    await worker.close()
    await backend.close()
    failOnRecordedErrors(armName, errors)
  }
}

async function runBusinessTransaction(
  armName: ArmName,
  enqueue: EnqueueInTransaction,
  { rollsBack }: { rollsBack: boolean }
): Promise<TransactionOutcome> {
  let businessRowId = ""

  try {
    await database.transaction(async (transaction) => {
      const [row] = await transaction
        .insert(businessRows)
        .values({ label: `transactional enqueue ${armName}` })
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

// Settled means every committed row's job ran, the back end reports at least that many jobs
// completed and the relay has no row left to publish. A job that turns up after that would need a
// row the relay never saw, so the counts read next are final.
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
      const outboxRows = await countOutboxRows(arm.name, queue)

      if (counts.completed < committedRowIds.length || outboxRows.unpublished > 0) {
        throw new Error(`${queue} has not settled on arm ${arm.name}`)
      }
    },
    { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
  )
}

export async function countOutboxRows(arm: ArmName, queue: string): Promise<OutboxRowCounts> {
  const rows = await database
    .select({ publishedAt: outbox.publishedAt })
    .from(outbox)
    .where(and(eq(outbox.arm, arm), eq(outbox.queue, queue)))
  const published = rows.filter((row) => row.publishedAt !== null).length

  return { published, unpublished: rows.length - published }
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
