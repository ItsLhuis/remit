import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm"

import { client, database } from "@/tests/integration/database"

import { type ArmName, type BusinessTransaction } from "./queueArm"
import { type JobData, outbox } from "./spikeSchemas"

const OUTBOX_CHANNEL = "queue_spike_outbox"

export type OutboxRow = typeof outbox.$inferSelect

export type PublishOutboxRow = (row: OutboxRow) => Promise<void>

export type OutboxRelayOptions = {
  batchSize: number
  leaseSeconds: number
  pollIntervalMs: number
}

export type OutboxRowOptions = Pick<
  typeof outbox.$inferInsert,
  "jobId" | "groupId" | "jobName" | "attempts" | "backoffMs"
>

export type OutboxRelay = {
  start(): Promise<void>
  stop(): Promise<void>
}

const DEFAULT_RELAY_OPTIONS: OutboxRelayOptions = {
  batchSize: 100,
  leaseSeconds: 30,
  pollIntervalMs: 1_000
}

// Postgres delivers a NOTIFY only when the transaction that sent it commits, so a relay woken by it
// never looks for a row that is not yet visible, and a rolled-back transaction wakes nobody.
export async function insertOutboxRow(
  transaction: BusinessTransaction,
  arm: ArmName,
  queue: string,
  data: JobData,
  options: OutboxRowOptions = {}
): Promise<void> {
  await transaction.insert(outbox).values({ ...options, arm, queue, data })
  await transaction.execute(sql`SELECT pg_notify(${OUTBOX_CHANNEL}, ${arm})`)
}

// Claiming sets a lease instead of holding a row lock across the enqueue, so the lock lasts one
// statement and a claimer that dies mid-publish only delays its rows until the lease runs out.
export async function claimOutboxRows(
  arm: ArmName,
  batchSize: number,
  leaseSeconds: number
): Promise<OutboxRow[]> {
  const claimable = database
    .select({ id: outbox.id })
    .from(outbox)
    .where(
      and(
        eq(outbox.arm, arm),
        isNull(outbox.publishedAt),
        or(isNull(outbox.claimedUntil), lt(outbox.claimedUntil, sql`now()`))
      )
    )
    .orderBy(outbox.id)
    .limit(batchSize)
    .for("update", { skipLocked: true })

  const rows = await database
    .update(outbox)
    .set({ claimedUntil: sql`now() + make_interval(secs => ${leaseSeconds})` })
    .where(inArray(outbox.id, claimable))
    .returning()

  return rows.sort((left, right) => left.id.localeCompare(right.id))
}

export async function markOutboxRowsPublished(ids: string[]): Promise<void> {
  if (ids.length === 0) return

  await database
    .update(outbox)
    .set({ publishedAt: sql`now()` })
    .where(inArray(outbox.id, ids))
}

// Claim, publish and mark are separate steps so a row can be left between any two of them. A
// publish that runs twice for one row is collapsed by the queue, because the job id is the outbox
// id. The poll covers a notification sent while the relay was not listening.
export function createOutboxRelay(
  arm: ArmName,
  publish: PublishOutboxRow,
  options: OutboxRelayOptions = DEFAULT_RELAY_OPTIONS
): OutboxRelay {
  let unlisten: (() => Promise<void>) | null = null
  let poller: NodeJS.Timeout | null = null
  let draining: Promise<void> | null = null
  let isWakePending = false
  let isStopped = false

  async function drain(): Promise<void> {
    while (!isStopped) {
      const rows = await claimOutboxRows(arm, options.batchSize, options.leaseSeconds)

      if (rows.length === 0) return

      for (const row of rows) {
        await publish(row)
      }

      await markOutboxRowsPublished(rows.map((row) => row.id))
    }
  }

  // One drain at a time: a wake that arrives mid-drain is remembered and runs one more pass after,
  // so a row committed while the current pass was claiming is never left for the poll.
  function wake(): void {
    if (isStopped) return

    if (draining) {
      isWakePending = true

      return
    }

    draining = drain().finally(() => {
      draining = null

      if (isWakePending) {
        isWakePending = false
        wake()
      }
    })
  }

  return {
    async start() {
      const subscription = await client.listen(OUTBOX_CHANNEL, (payload) => {
        if (payload === arm) wake()
      })

      unlisten = subscription.unlisten
      poller = setInterval(wake, options.pollIntervalMs)
      wake()
    },
    async stop() {
      isStopped = true

      if (poller) clearInterval(poller)

      await unlisten?.()
      await draining
    }
  }
}
