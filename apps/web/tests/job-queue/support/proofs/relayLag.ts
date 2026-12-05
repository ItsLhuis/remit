import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

import { database } from "@/tests/integration/database"

import { createBullmqArm } from "../bullmqArm"
import { type LatencySummary, summarizeLatencies } from "../loadReport"
import {
  createOutboxRelay,
  insertOutboxRow,
  type OutboxRelay,
  type PublishOutboxRow
} from "../outboxRelay"
import { createPgBossArm } from "../pgBossArm"
import { type ArmName, type BusinessTransaction, type QueueArm } from "../queueArm"
import { businessRows } from "../spikeSchemas"
import { runAtSteadyRate, type SteadyRateReading } from "../steadyRate"

const DRAIN_INTERVAL_MS = 100
// Waited after the last event's first run, so a second delivery already under way reaches its
// handler and is counted as a duplicate rather than missed.
const QUIET_PERIOD_MS = 5_000

// The four ways an event reaches a handler: arms A and B through the outbox relay, and arm C both
// through the same relay and sent straight from the business transaction.
export type RelayLagVariant = "A" | "B" | "C-relay" | "C-direct"

export type RelayLagLoad = {
  ratePerSecond: number
  durationSeconds: number
  burstEvents: number
  workerConcurrency: number
  drainTimeoutMs: number
}

// Every time is the test process's `performance.now()`, the one clock the relay, the handlers and
// the committing code all read. `commitToEnqueuedMs` is null for a variant with no relay, whose
// event is enqueued by the commit itself.
export type RelayLagResult = {
  variant: RelayLagVariant
  sustained: {
    events: number
    schedule: SteadyRateReading
    commitToEnqueuedMs: LatencySummary | null
    commitToHandlerStartMs: LatencySummary
    commitMs: LatencySummary
    baselineCommitMs: LatencySummary
  }
  burst: {
    events: number
    transactionMs: number
    commitToLastEnqueuedMs: number | null
    commitToLastHandlerStartMs: number
  }
  lost: number
  duplicates: number
  failedCommits: number
  wallMs: number
}

type EventTimes = {
  committedAt: number
  enqueuedAt: number | null
  handlerStarts: number[]
}

type Tracker = ReturnType<typeof createTracker>

// Each event is its own business transaction: a business row and one enqueue. Between two events a
// baseline transaction writes the same row with no enqueue, so the commit latency the enqueue adds
// is measured under the same load, at the same rate and against the same database. The baseline
// doubles the commits the database takes (two a slot), so the lag is measured under more load than
// the events alone would put on it.
export async function runRelayLag(
  variant: RelayLagVariant,
  load: RelayLagLoad
): Promise<RelayLagResult> {
  const startedAt = performance.now()
  const queue = `relay-lag-${variant.toLowerCase()}`
  const tracker = createTracker()
  const { arm, relay, enqueue } = createVariant(variant, queue, tracker)
  const sustainedEvents = load.ratePerSecond * load.durationSeconds
  const commitMs: number[] = []
  const baselineCommitMs: number[] = []

  try {
    await arm.start()
    await arm.work(queue, async (job) => tracker.markHandlerStart(readKey(job.data)), {
      concurrency: load.workerConcurrency
    })
    await relay?.start()

    const schedule = await runAtSteadyRate({
      ratePerSecond: load.ratePerSecond * 2,
      count: sustainedEvents * 2,
      run: async (slot) => {
        const isEvent = slot % 2 === 0
        const key = `${variant}-${Math.floor(slot / 2)}`
        const transactionStartedAt = performance.now()

        await database.transaction(async (transaction) => {
          await writeBusinessRow(transaction, variant)

          if (isEvent) await enqueue(transaction, key)
        })

        const committedAt = performance.now()

        if (!isEvent) {
          baselineCommitMs.push(committedAt - transactionStartedAt)

          return
        }

        commitMs.push(committedAt - transactionStartedAt)
        tracker.markCommitted(key, committedAt)
      }
    })

    await waitForFirstRuns(tracker, load.drainTimeoutMs)

    const burstKeys = Array.from(
      { length: load.burstEvents },
      (_, index) => `${variant}-burst-${index}`
    )
    const burstStartedAt = performance.now()

    await database.transaction(async (transaction) => {
      await writeBusinessRow(transaction, variant)

      for (const key of burstKeys) await enqueue(transaction, key)
    })

    const burstCommittedAt = performance.now()

    for (const key of burstKeys) tracker.markCommitted(key, burstCommittedAt)

    await waitForFirstRuns(tracker, load.drainTimeoutMs)
    await delay(QUIET_PERIOD_MS)

    const sustainedKeys = Array.from(
      { length: sustainedEvents },
      (_, index) => `${variant}-${index}`
    )
    const burstTimes = burstKeys.flatMap((key) => tracker.timesOf(key) ?? [])
    const lastOf = (values: number[]): number => Math.max(...values) - burstCommittedAt

    return {
      variant,
      sustained: {
        events: sustainedEvents,
        schedule,
        commitToEnqueuedMs: relay
          ? summarizeLatencies(tracker.lags(sustainedKeys, "enqueued"))
          : null,
        commitToHandlerStartMs: summarizeLatencies(tracker.lags(sustainedKeys, "handlerStart")),
        commitMs: summarizeLatencies(commitMs),
        baselineCommitMs: summarizeLatencies(baselineCommitMs)
      },
      burst: {
        events: load.burstEvents,
        transactionMs: burstCommittedAt - burstStartedAt,
        commitToLastEnqueuedMs: relay
          ? lastOf(burstTimes.map((times) => times.enqueuedAt ?? Number.POSITIVE_INFINITY))
          : null,
        commitToLastHandlerStartMs: lastOf(
          burstTimes.map((times) => times.handlerStarts[0] ?? Number.POSITIVE_INFINITY)
        )
      },
      lost: tracker.countRuns((runs) => runs === 0),
      duplicates: tracker.countRuns((runs) => runs > 1),
      failedCommits: schedule.failures.length,
      wallMs: performance.now() - startedAt
    }
  } finally {
    await relay?.stop()
    await arm.stop()
  }
}

// On arms A and B the arm's own relay is left off and an equivalent one started here around the
// arm's publish step, so the moment each row reaches the queue is recorded. Arm C fed by the relay
// writes the same outbox row arms A and B write.
function createVariant(
  variant: RelayLagVariant,
  queue: string,
  tracker: Tracker
): {
  arm: QueueArm
  relay: OutboxRelay | null
  enqueue: (transaction: BusinessTransaction, key: string) => Promise<void>
} {
  if (variant === "C-direct") {
    const arm = createPgBossArm()

    return {
      arm,
      relay: null,
      enqueue: (transaction, key) => arm.enqueue(transaction, queue, { key })
    }
  }

  const armName: ArmName = variant === "C-relay" ? "C" : variant
  const arm = armName === "C" ? createPgBossArm() : createBullmqArm(armName, { startsRelay: false })
  const publish: PublishOutboxRow = async (row) => {
    await arm.publishOutboxRow(row)
    tracker.markEnqueued(readKey(row.data))
  }

  return {
    arm,
    relay: createOutboxRelay(armName, publish),
    enqueue: (transaction, key) => insertOutboxRow(transaction, armName, queue, { key })
  }
}

function createTracker() {
  const events = new Map<string, EventTimes>()

  function timesFor(key: string): EventTimes {
    const existing = events.get(key)

    if (existing) return existing

    const created: EventTimes = { committedAt: Number.NaN, enqueuedAt: null, handlerStarts: [] }

    events.set(key, created)

    return created
  }

  return {
    markCommitted(key: string, at: number): void {
      timesFor(key).committedAt = at
    },
    markEnqueued(key: string): void {
      const times = timesFor(key)

      times.enqueuedAt ??= performance.now()
    },
    markHandlerStart(key: string): void {
      timesFor(key).handlerStarts.push(performance.now())
    },
    timesOf(key: string): EventTimes | undefined {
      return events.get(key)
    },
    // A committed event that has not run yet; an event the tracker heard of only from a handler or
    // the relay, never committed, would be a phantom and counts as run.
    pendingCount(): number {
      return [...events.values()].filter(
        (times) => !Number.isNaN(times.committedAt) && times.handlerStarts.length === 0
      ).length
    },
    lags(keys: string[], to: "enqueued" | "handlerStart"): number[] {
      return keys.flatMap((key) => {
        const times = events.get(key)
        const at = to === "enqueued" ? times?.enqueuedAt : times?.handlerStarts[0]

        return times && at !== null && at !== undefined ? [at - times.committedAt] : []
      })
    },
    countRuns(matches: (runs: number) => boolean): number {
      return [...events.values()].filter(
        (times) => !Number.isNaN(times.committedAt) && matches(times.handlerStarts.length)
      ).length
    }
  }
}

// Returns once every committed event has run or the timeout passes; what is still pending then is
// counted as lost, so a timeout is a finding rather than an error.
async function waitForFirstRuns(tracker: Tracker, timeoutMs: number): Promise<void> {
  const deadline = performance.now() + timeoutMs

  while (tracker.pendingCount() > 0 && performance.now() < deadline) {
    await delay(DRAIN_INTERVAL_MS)
  }
}

async function writeBusinessRow(
  transaction: BusinessTransaction,
  variant: RelayLagVariant
): Promise<void> {
  await transaction.insert(businessRows).values({ label: `relay lag ${variant}` })
}

function readKey(data: Record<string, unknown>): string {
  const { key } = data

  if (typeof key !== "string") throw new Error("An event arrived without its key")

  return key
}
