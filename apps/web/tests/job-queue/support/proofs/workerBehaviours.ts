import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

import { vi } from "vitest"

import { database } from "@/tests/integration/database"

import { createPgBossArm, type UnservedQueueProbe } from "../pgBossArm"
import {
  type EnqueueOptions,
  type FailedAttempt,
  type JobCounts,
  type JobIdProbe,
  type QueueArm,
  type QueuePolicy,
  type RetentionPolicy,
  type RetentionReading,
  type StateCountsReading,
  toKeyedJobId
} from "../queueArm"
import { createScheduledJobStatsStore, type ScheduledJobStatsReading } from "../scheduledJobStats"
import { type JobData } from "../spikeSchemas"

const SETTLE_TIMEOUT_MS = 90_000
const WAIT_INTERVAL_MS = 50

// What `DEFAULT_JOB_OPTIONS` in `lib/jobs/queue.ts` sets: five attempts, completed jobs kept 24 h and
// at most 1,000, failed jobs 7 days. Retention is kept at production's values because it is only
// read back; the backoff is scaled down below.
export const DEFAULT_ATTEMPTS = 5

export const PRODUCTION_RETENTION: RetentionPolicy = {
  completedAgeSeconds: 60 * 60 * 24,
  completedCount: 1_000,
  failedAgeSeconds: 60 * 60 * 24 * 7
}

// Production backs off from 5 s; pg-boss takes whole seconds, so the suite backs off from 1 s, its
// shortest.
export const BACKOFF_BASE_MS = 1_000

// The per-job override, as the webhook job's (`features/webhooks/deliveries.ts`) is: a different
// number of attempts from a longer base delay.
export const OVERRIDE_ATTEMPTS = 3
export const OVERRIDE_BACKOFF_FACTOR = 2

// Long enough after the last expected call for a second exhausted call, or a late retry, to land:
// several of pg-boss's polling intervals.
const GRACE_MS = 2_000

export const RETRY_JOB_NAMES = {
  defaultPolicy: "always-fails",
  overridePolicy: "always-fails-override",
  recovers: "recovers"
} as const

export const JOB_ID_SHAPES = {
  colon: "invoice:42",
  threeColonParts: "invoice:42:2026",
  allDigits: "4242",
  empty: "",
  plainText: "invoice-42",
  nameBasedUuid: toKeyedJobId("job-id-shape")
} as const

export type JobIdShape = keyof typeof JOB_ID_SHAPES

export const SCHEDULED_JOB_NAME = "sweep"

type RetryJobName = (typeof RETRY_JOB_NAMES)[keyof typeof RETRY_JOB_NAMES]

export type RecordedFailure = Omit<FailedAttempt, "job" | "error"> & {
  jobId: string
  name: string
  message: string
}

export type RetriedJob = {
  jobIds: string[]
  attemptStartsMs: number[]
  gapsMs: number[]
  failures: RecordedFailure[]
  exhaustedJobIds: string[]
  isCompleted: boolean
}

export type RetriesResult = {
  backoffBaseMs: number
  jobs: Record<RetryJobName, RetriedJob>
}

export type PendingDuplicateResult = {
  countsWhilePending: JobCounts
  runs: number
  countsAfterRun: JobCounts
}

export type RetentionResult = {
  reading: RetentionReading
  cappedQueue: { completedCount: number; completedRuns: number; counts: JobCounts }
}

export type UnhandledNameResult = {
  completedNames: string[]
  finalFailures: RecordedFailure[]
  failures: RecordedFailure[]
  unservedQueue: UnservedQueueProbe | null
}

// `rereadCounts` is read the moment the held job and the three behind it have completed;
// `msUntilCurrent` is how long after that the reader first saw them gone.
export type MetricsResult = {
  stateCounts: StateCountsReading
  stats: ScheduledJobStatsReading
  runStartedAtSeconds: number
  readAtSeconds: number
  rereadCounts: StateCountsReading
  msUntilCurrent: number
}

// Three jobs on one queue configured with the default policy: one always fails, one always fails
// under a per-job override, one fails its first attempt only. The handler throws at once, so the
// gap between two attempts' starts is the backoff plus whatever pg-boss adds to promote the retry.
export async function runRetries(): Promise<RetriesResult> {
  const queue = "retries"
  const backoffBaseMs = BACKOFF_BASE_MS
  const arm = createPgBossArm()
  const startedAt = performance.now()
  const jobs = Object.fromEntries(
    Object.values(RETRY_JOB_NAMES).map((name) => [name, createRetriedJob()])
  ) as Record<RetryJobName, RetriedJob>

  function recordOf(name: string): RetriedJob {
    const job = jobs[name as RetryJobName]

    if (!job) throw new Error(`An unexpected job "${name}" ran on ${queue}`)

    return job
  }

  await arm.start()

  try {
    await arm.configureQueue(queue, defaultPolicy(backoffBaseMs))
    await arm.work(
      queue,
      async (job) => {
        const record = recordOf(job.name)

        record.jobIds.push(job.id)
        record.attemptStartsMs.push(performance.now() - startedAt)

        if (job.name === RETRY_JOB_NAMES.recovers && record.attemptStartsMs.length > 1) return

        throw new Error(`${job.name} fails attempt ${record.attemptStartsMs.length}`)
      },
      {
        concurrency: 3,
        onFailedAttempt: (failure) => recordOf(failure.job.name).failures.push(toRecorded(failure)),
        onExhausted: async (job) => void recordOf(job.name).exhaustedJobIds.push(job.id),
        onCompleted: (job) => {
          recordOf(job.name).isCompleted = true
        }
      }
    )

    await database.transaction(async (transaction) => {
      await arm.enqueue(transaction, queue, {}, { name: RETRY_JOB_NAMES.defaultPolicy })
      await arm.enqueue(
        transaction,
        queue,
        {},
        {
          name: RETRY_JOB_NAMES.overridePolicy,
          retry: {
            attempts: OVERRIDE_ATTEMPTS,
            backoffMs: backoffBaseMs * OVERRIDE_BACKOFF_FACTOR
          }
        }
      )
      await arm.enqueue(transaction, queue, {}, { name: RETRY_JOB_NAMES.recovers })
    })

    await waitUntil(
      () =>
        jobs[RETRY_JOB_NAMES.defaultPolicy].exhaustedJobIds.length > 0 &&
        jobs[RETRY_JOB_NAMES.overridePolicy].exhaustedJobIds.length > 0 &&
        jobs[RETRY_JOB_NAMES.recovers].isCompleted,
      "the retries to settle"
    )
    await delay(GRACE_MS)

    for (const job of Object.values(jobs)) {
      job.gapsMs = job.attemptStartsMs
        .slice(1)
        .map((startMs, index) => Math.round(startMs - (job.attemptStartsMs[index] ?? startMs)))
    }

    return { backoffBaseMs, jobs }
  } finally {
    await arm.stop()
  }
}

// No worker runs while the duplicate is enqueued, so the first job is still pending in pg-boss when
// the second enqueue, in a transaction of its own, reaches it.
export async function runPendingDuplicate(): Promise<PendingDuplicateResult> {
  const queue = "pending-duplicate"
  const key = "pending-duplicate"
  const arm = createPgBossArm()
  let runs = 0

  await arm.start()

  try {
    await enqueueOne(arm, queue, { copy: 1 }, { key })
    await waitUntilQueued(arm, queue, 1)
    await enqueueOne(arm, queue, { copy: 2 }, { key })
    await waitUntilQueued(arm, queue, 1)

    const countsWhilePending = await arm.countJobs(queue)

    await arm.work(
      queue,
      async () => {
        runs += 1
      },
      { concurrency: 1 }
    )
    await waitUntil(() => runs > 0, "the pending job to run")
    await delay(GRACE_MS)

    return {
      countsWhilePending,
      runs,
      countsAfterRun: await arm.countJobs(queue)
    }
  } finally {
    await arm.stop()
  }
}

export async function runJobIdProbes(): Promise<Record<JobIdShape, JobIdProbe>> {
  const queue = "job-id-shapes"
  const arm = createPgBossArm()
  const probes: Partial<Record<JobIdShape, JobIdProbe>> = {}

  await arm.start()

  try {
    for (const [shape, jobId] of Object.entries(JOB_ID_SHAPES)) {
      probes[shape as JobIdShape] = await arm.probeJobId(queue, jobId)
    }

    return probes as Record<JobIdShape, JobIdProbe>
  } finally {
    await arm.stop()
  }
}

// One job completes and one fails on a queue configured with production's retention, which is then
// read back from what pg-boss stored for those two jobs. A second queue caps completed jobs at two
// and runs four, to show whether the cap is enforced rather than only stored.
export async function runRetention(): Promise<RetentionResult> {
  const queue = "retention"
  const cappedQueue = "retention-cap"
  const cappedCount = 2
  const cappedRuns = 4
  const backoffBaseMs = BACKOFF_BASE_MS
  const arm = createPgBossArm()
  const completedIds: string[] = []
  const failedIds: string[] = []
  let cappedCompletions = 0

  await arm.start()

  try {
    await arm.configureQueue(queue, defaultPolicy(backoffBaseMs))
    await arm.configureQueue(cappedQueue, {
      retry: { attempts: DEFAULT_ATTEMPTS, backoffMs: backoffBaseMs },
      retention: { ...PRODUCTION_RETENTION, completedCount: cappedCount }
    })
    await arm.work(
      queue,
      async (job) => {
        if (job.name === "fails") throw new Error("This job always fails")
      },
      {
        concurrency: 2,
        onCompleted: (job) => void completedIds.push(job.id),
        onFailedAttempt: (failure) => {
          if (failure.isFinal) failedIds.push(failure.job.id)
        }
      }
    )
    await arm.work(cappedQueue, async () => {}, {
      concurrency: 1,
      onCompleted: () => {
        cappedCompletions += 1
      }
    })

    await database.transaction(async (transaction) => {
      await arm.enqueue(transaction, queue, {}, { name: "succeeds" })
      await arm.enqueue(
        transaction,
        queue,
        {},
        { name: "fails", retry: { attempts: 1, backoffMs: backoffBaseMs } }
      )

      for (let run = 0; run < cappedRuns; run += 1) {
        await arm.enqueue(transaction, cappedQueue, { run })
      }
    })

    await waitUntil(
      () => completedIds.length > 0 && failedIds.length > 0 && cappedCompletions === cappedRuns,
      "the retention jobs to finish"
    )

    const [completed] = completedIds
    const [failed] = failedIds

    if (!completed || !failed) throw new Error("The retention jobs did not finish")

    // A failure is signalled before pg-boss has stored it, and pg-boss makes its dead letter copy in
    // that same write, so the reading is retried until the failed job's record is there.
    const reading = await vi.waitFor(
      async () => {
        const read = await arm.readRetention(queue, { completed, failed })

        if (read.failedRecord === "deadLetterCopy" && read.failedAgeSeconds === null) {
          throw new Error("The dead letter copy is not stored yet")
        }

        return read
      },
      { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
    )

    await delay(GRACE_MS)

    const counts = await arm.countJobs(cappedQueue)

    return {
      reading,
      cappedQueue: { completedCount: cappedCount, completedRuns: cappedRuns, counts }
    }
  } finally {
    await arm.stop()
  }
}

// As `processJob` in `lib/jobs/worker.ts`: one queue, a handler per job name, and a name with none
// throws. The unknown job is given one attempt so its failure is final at once.
export async function runUnhandledName(): Promise<UnhandledNameResult> {
  const queue = "dispatch"
  const backoffBaseMs = BACKOFF_BASE_MS
  const handlers: Record<string, () => Promise<void>> = { known: async () => {} }
  const arm = createPgBossArm()
  const completedNames: string[] = []
  const failures: RecordedFailure[] = []

  await arm.start()

  try {
    await arm.configureQueue(queue, defaultPolicy(backoffBaseMs))
    await arm.work(
      queue,
      async (job) => {
        const handler = handlers[job.name]

        if (!handler) throw new Error(`No handler registered for job "${job.name}"`)

        await handler()
      },
      {
        concurrency: 2,
        onCompleted: (job) => void completedNames.push(job.name),
        onFailedAttempt: (failure) => void failures.push(toRecorded(failure))
      }
    )

    await database.transaction(async (transaction) => {
      await arm.enqueue(transaction, queue, {}, { name: "known" })
      await arm.enqueue(
        transaction,
        queue,
        {},
        { name: "unknown", retry: { attempts: 1, backoffMs: backoffBaseMs } }
      )
    })

    await waitUntil(
      () =>
        completedNames.includes("known") &&
        (completedNames.includes("unknown") || failures.some((failure) => failure.isFinal)),
      "the dispatched jobs to finish"
    )
    await delay(GRACE_MS)

    return {
      completedNames,
      finalFailures: failures.filter((failure) => failure.isFinal),
      failures,
      unservedQueue: null
    }
  } finally {
    await arm.stop()
  }
}

// What a pg-boss job name nobody handles looks like when each name has its queue: recorded, not
// asserted against production, which has one queue.
export async function runUnservedQueue(waitMs: number): Promise<UnservedQueueProbe> {
  const arm = createPgBossArm()

  await arm.start()

  try {
    return await arm.probeUnservedQueue("unserved", waitMs)
  } finally {
    await arm.stop()
  }
}

// One instance works the queue with concurrency 1 and records the scheduled-job stats, as the
// worker container does; a second instance that never works anything reads the counts and the
// stats, as the app container answering `/api/metrics` does. The queue is driven into every
// counted state: two sweeps complete, a sweep fails for good, a job waits out a minute's retry, a
// job holds the only worker slot and three wait behind it.
export async function runMetrics(): Promise<MetricsResult> {
  const queue = "metrics"
  const worker = createPgBossArm()
  // Refreshes pg-boss's cached counts every second: with the default minute, a count read after a
  // change was measured 59 s behind it.
  const reader = createPgBossArm({ statsIntervalSeconds: 1 })
  const workerStats = createScheduledJobStatsStore()
  const readerStats = createScheduledJobStatsStore()
  const statsWrites: Promise<void>[] = []
  const completed: string[] = []
  const failures: RecordedFailure[] = []
  let isHoldStarted = false
  let releaseHold = (): void => {}
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve
  })
  const runStartedAtSeconds = Math.floor(Date.now() / 1000)

  function recordStats(name: string, outcome: "completed" | "failed"): void {
    if (name === SCHEDULED_JOB_NAME) statsWrites.push(workerStats.record(name, outcome, Date.now()))
  }

  await workerStats.clear()
  await worker.start()
  await reader.start()

  try {
    await worker.configureQueue(queue, defaultPolicy(BACKOFF_BASE_MS))
    await worker.work(
      queue,
      async (job) => {
        if (job.name === "hold") {
          isHoldStarted = true
          await hold
        }

        if (job.data.fails === true) throw new Error(`${job.name} fails`)
      },
      {
        concurrency: 1,
        onCompleted: (job) => {
          completed.push(job.name)
          recordStats(job.name, "completed")
        },
        onFailedAttempt: (failure) => {
          failures.push(toRecorded(failure))

          if (failure.isFinal) recordStats(failure.job.name, "failed")
        }
      }
    )

    await enqueueOne(worker, queue, {}, { name: SCHEDULED_JOB_NAME })
    await enqueueOne(worker, queue, {}, { name: SCHEDULED_JOB_NAME })
    await enqueueOne(
      worker,
      queue,
      { fails: true },
      { name: SCHEDULED_JOB_NAME, retry: { attempts: 1, backoffMs: BACKOFF_BASE_MS } }
    )
    await enqueueOne(
      worker,
      queue,
      { fails: true },
      { name: "retry-later", retry: { attempts: 2, backoffMs: 60_000 } }
    )
    await waitUntil(
      () =>
        completed.length === 2 &&
        failures.some((failure) => failure.isFinal) &&
        failures.some((failure) => failure.name === "retry-later"),
      "the finished jobs"
    )

    await enqueueOne(worker, queue, {}, { name: "hold" })
    await waitUntil(() => isHoldStarted, "the held job to start")

    for (let index = 0; index < 3; index += 1) {
      await enqueueOne(worker, queue, {}, { name: "waiting" })
    }

    await waitUntilQueued(worker, queue, 8)
    await Promise.all(statsWrites)

    const stateCounts = await reader.readStateCounts(queue)
    const stats = await readerStats.read(SCHEDULED_JOB_NAME)
    const readAtSeconds = Math.floor(Date.now() / 1000)

    releaseHold()
    await waitUntil(() => completed.length === 6, "the held and waiting jobs")

    const drainedAt = performance.now()
    const rereadCounts = await reader.readStateCounts(queue)

    await vi.waitFor(
      async () => {
        const { counts } = await reader.readStateCounts(queue)

        if (counts.waiting > 0 || counts.active > 0) {
          throw new Error("The reader still counts the drained jobs")
        }
      },
      { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
    )

    return {
      stateCounts,
      stats,
      runStartedAtSeconds,
      readAtSeconds,
      rereadCounts,
      msUntilCurrent: Math.round(performance.now() - drainedAt)
    }
  } finally {
    releaseHold()
    await reader.stop()
    await worker.stop()
    await workerStats.close()
    await readerStats.close()
  }
}

function defaultPolicy(backoffBaseMs: number): QueuePolicy {
  return {
    retry: { attempts: DEFAULT_ATTEMPTS, backoffMs: backoffBaseMs },
    retention: PRODUCTION_RETENTION
  }
}

function createRetriedJob(): RetriedJob {
  return {
    jobIds: [],
    attemptStartsMs: [],
    gapsMs: [],
    failures: [],
    exhaustedJobIds: [],
    isCompleted: false
  }
}

function toRecorded({ job, error, ...failure }: FailedAttempt): RecordedFailure {
  return {
    ...failure,
    jobId: job.id,
    name: job.name,
    message: error instanceof Error ? error.message : String(error)
  }
}

async function enqueueOne(
  arm: QueueArm,
  queue: string,
  data: JobData,
  options?: EnqueueOptions
): Promise<void> {
  await database.transaction((transaction) => arm.enqueue(transaction, queue, data, options))
}

async function waitUntilQueued(arm: QueueArm, queue: string, jobs: number): Promise<void> {
  await vi.waitFor(
    async () => {
      const counts = await arm.countJobs(queue)

      if (counts.total < jobs) throw new Error(`${queue} does not hold ${jobs} job(s) yet`)
    },

    { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
  )
}

async function waitUntil(isDone: () => boolean, what: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!isDone()) throw new Error(`Timed out waiting for ${what}`)
    },
    { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
  )
}
