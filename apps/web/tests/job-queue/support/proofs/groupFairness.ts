import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

import { vi } from "vitest"

import { database } from "@/tests/integration/database"

import { createArm } from "../arms"
import { createBullmqArm } from "../bullmqArm"
import {
  type ArmName,
  type BusinessTransaction,
  type JobCounts,
  type JobHandler,
  type QueueArm
} from "../queueArm"
import { businessRows } from "../spikeSchemas"

const BULK_QUEUE = "bulk"
const INTERACTIVE_QUEUE = "interactive"
const SCHEDULED_QUEUE = "scheduled"
const QUEUES = [BULK_QUEUE, INTERACTIVE_QUEUE, SCHEDULED_QUEUE]

const BULK_CONCURRENCY = 4
const INTERACTIVE_CONCURRENCY = 1
const SCHEDULED_CONCURRENCY = 1
export const GROUP_CONCURRENCY = 2

const SAMPLE_INTERVAL_MS = 50
const JOBS_PER_TRANSACTION = 20
const DEFAULT_SETTLE_TIMEOUT_MS = 180_000

const ENTITY_GROUPS = { entityOne: "entity-1", entityTwo: "entity-2" } as const

// The sweep is enqueued, and interactive jobs stop, once entity 1 has
// `sweepAtEntityOnePending` jobs or fewer pending, half of them unless set. `settleTimeoutMs` bounds
// the wait for every job to run.
export type GroupFairnessOptions = {
  entityOneJobs: number
  entityTwoJobs: number
  handlerMs: number
  interactiveIntervalMs: number
  sweepAtEntityOnePending?: number
  settleTimeoutMs?: number
}

export type JobKind = "entityOne" | "entityTwo" | "interactive" | "sweep"

export type ActiveCounts = Record<JobKind, number>

export type ActiveSample = {
  atMs: number
  instances: ActiveCounts[]
}

// Times are milliseconds from the start of the run. Pending means committed and not yet started,
// counted across both instances when the job's handler started or finished.
export type TimedJob = {
  key: string
  instance: number
  enqueuedAtMs: number
  startedAtMs: number
  finishedAtMs: number
  entityOnePendingAtStart: number
  entityOnePendingAtFinish: number
}

// `entityOneStartsMs` and `entityOneFinishesMs` hold every entity 1 job's start and finish, in the
// order they happened.
export type GroupFairnessResult = {
  maxEntityOneActive: number
  sampledMaxEntityOneActive: number
  samples: ActiveSample[]
  entityTwoJobs: TimedJob[]
  interactiveJobs: TimedJob[]
  sweep: TimedJob | null
  entityOneStartsMs: number[]
  entityOneFinishesMs: number[]
  enqueuedKeys: string[]
  runsPerKey: Map<string, number>
  counts: Record<string, JobCounts>
  durationMs: number
}

type BulkKind = keyof typeof ENTITY_GROUPS

type RunState = ReturnType<typeof createRunState>

// Two arm instances stand for two worker processes, each working the three queues. On arms A and B
// only the first runs the outbox relay: the arm obliterates a Redis queue the first time it opens it
// to publish, so a second publishing instance would wipe the jobs the first had already published.
// Entity 1's jobs are all committed before entity 2's, so a back end that runs a queue in order
// starts entity 2 only once entity 1 has nothing left pending. Interactive jobs arrive on their own
// queue until the sweep is enqueued (`sweepAtEntityOnePending`).
export async function runGroupFairness(
  armName: ArmName,
  options: GroupFairnessOptions
): Promise<GroupFairnessResult> {
  const instances = createWorkerInstances(armName)
  const run = createRunState(options)
  const settleTimeoutMs = options.settleTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS
  const background: Promise<void>[] = []
  const timers: NodeJS.Timeout[] = []
  let isSweepEnqueued = false

  function enqueueInBackground(enqueue: () => Promise<void>): void {
    background.push(enqueue())
  }

  try {
    for (const instance of instances) {
      await instance.start()
    }

    for (const [index, instance] of instances.entries()) {
      const handler = createHandler(run, index, options.handlerMs)

      await instance.work(BULK_QUEUE, handler, {
        concurrency: BULK_CONCURRENCY,
        groupConcurrency: GROUP_CONCURRENCY
      })
      await instance.work(INTERACTIVE_QUEUE, handler, { concurrency: INTERACTIVE_CONCURRENCY })
      await instance.work(SCHEDULED_QUEUE, handler, { concurrency: SCHEDULED_CONCURRENCY })
    }

    const [producer] = instances

    if (!producer) throw new Error("No worker instance was created")

    run.startedAt = performance.now()

    let interactiveIndex = 0

    timers.push(
      setInterval(() => {
        run.sample()

        if (isSweepEnqueued || !run.isMidRun()) return

        isSweepEnqueued = true
        enqueueInBackground(() => enqueueOne(producer, run, SCHEDULED_QUEUE, "sweep", "sweep"))
      }, SAMPLE_INTERVAL_MS),
      setInterval(() => {
        if (isSweepEnqueued) return

        const key = `interactive-${interactiveIndex}`

        interactiveIndex += 1
        enqueueInBackground(() => enqueueOne(producer, run, INTERACTIVE_QUEUE, "interactive", key))
      }, options.interactiveIntervalMs)
    )

    await enqueueBulk(producer, run, "entityOne", options.entityOneJobs)
    await enqueueBulk(producer, run, "entityTwo", options.entityTwoJobs)
    await vi.waitFor(
      () => {
        if (!isSweepEnqueued) throw new Error("The sweep has not been enqueued yet")

        run.assertEveryEnqueuedJobRan()
      },
      { timeout: settleTimeoutMs, interval: SAMPLE_INTERVAL_MS }
    )

    const durationMs = performance.now() - run.startedAt

    for (const timer of timers) clearInterval(timer)

    await Promise.all(background)

    // A back end records a completion after the handler returns, so the counts are read once every
    // committed job shows as completed; nothing is enqueued after this point, so they are final.
    const counts = await vi.waitFor(
      async () => {
        const settled: Record<string, JobCounts> = {}

        for (const queue of QUEUES) {
          settled[queue] = await producer.countJobs(queue)
        }

        if (QUEUES.some((queue) => (settled[queue]?.completed ?? 0) < run.committedTo(queue))) {
          throw new Error(`The jobs have not all completed on arm ${armName}`)
        }

        return settled
      },
      { timeout: settleTimeoutMs, interval: SAMPLE_INTERVAL_MS }
    )

    return { ...run.toResult(), counts, durationMs }
  } finally {
    for (const timer of timers) clearInterval(timer)

    await stopAll(instances)
  }
}

function createWorkerInstances(armName: ArmName): QueueArm[] {
  if (armName === "C") return [createArm("C"), createArm("C")]

  return [
    createBullmqArm(armName),
    createBullmqArm(armName, { startsRelay: false, clearsQueues: false })
  ]
}

function createRunState(options: GroupFairnessOptions) {
  const emptyCounts = (): ActiveCounts => ({ entityOne: 0, entityTwo: 0, interactive: 0, sweep: 0 })
  const active = [emptyCounts(), emptyCounts()]
  const committed = emptyCounts()
  const started: Record<JobKind, Set<string>> = {
    entityOne: new Set(),
    entityTwo: new Set(),
    interactive: new Set(),
    sweep: new Set()
  }
  const enqueuedAt = new Map<string, number>()
  const runsPerKey = new Map<string, number>()
  const timed = new Map<string, TimedJob>()
  const entityOneStartsMs: number[] = []
  const entityOneFinishesMs: number[] = []
  const samples: ActiveSample[] = []
  const sweepAtEntityOnePending = options.sweepAtEntityOnePending ?? options.entityOneJobs / 2
  let maxEntityOneActive = 0

  const pending = (kind: JobKind): number => committed[kind] - started[kind].size
  const entityOneActive = (counts: ActiveCounts[]): number =>
    counts.reduce((sum, instance) => sum + instance.entityOne, 0)

  const state = {
    startedAt: performance.now(),
    elapsed(): number {
      return performance.now() - state.startedAt
    },
    markEnqueued(key: string): void {
      enqueuedAt.set(key, state.elapsed())
    },
    markCommitted(kind: JobKind, jobs: number): void {
      committed[kind] += jobs
    },
    committedTo(queue: string): number {
      if (queue === BULK_QUEUE) return committed.entityOne + committed.entityTwo
      if (queue === INTERACTIVE_QUEUE) return committed.interactive

      return committed.sweep
    },
    isMidRun(): boolean {
      return (
        committed.entityOne === options.entityOneJobs &&
        pending("entityOne") <= sweepAtEntityOnePending
      )
    },
    onStart(instance: number, key: string, kind: JobKind): void {
      const counts = active[instance]

      if (!counts) throw new Error(`No worker instance ${instance}`)

      runsPerKey.set(key, (runsPerKey.get(key) ?? 0) + 1)
      started[kind].add(key)
      counts[kind] += 1
      maxEntityOneActive = Math.max(maxEntityOneActive, entityOneActive(active))

      if (kind === "entityOne") {
        entityOneStartsMs.push(state.elapsed())

        return
      }

      timed.set(key, {
        key,
        instance,
        enqueuedAtMs: enqueuedAt.get(key) ?? Number.NaN,
        startedAtMs: state.elapsed(),
        finishedAtMs: Number.NaN,
        entityOnePendingAtStart: pending("entityOne"),
        entityOnePendingAtFinish: Number.NaN
      })
    },
    onFinish(instance: number, key: string, kind: JobKind): void {
      const counts = active[instance]

      if (!counts) throw new Error(`No worker instance ${instance}`)

      counts[kind] -= 1

      if (kind === "entityOne") entityOneFinishesMs.push(state.elapsed())

      const job = timed.get(key)

      if (!job) return

      job.finishedAtMs = state.elapsed()
      job.entityOnePendingAtFinish = pending("entityOne")
    },
    sample(): void {
      samples.push({ atMs: state.elapsed(), instances: active.map((counts) => ({ ...counts })) })
    },
    assertEveryEnqueuedJobRan(): void {
      const missing = [...enqueuedAt.keys()].filter((key) => !runsPerKey.has(key))

      if (missing.length > 0) throw new Error(`${missing.length} job(s) have not run yet`)
    },
    toResult(): Omit<GroupFairnessResult, "counts" | "durationMs"> {
      const timedOf = (kind: JobKind): TimedJob[] =>
        [...timed.values()].filter((job) => started[kind].has(job.key))

      return {
        maxEntityOneActive,
        sampledMaxEntityOneActive: Math.max(
          0,
          ...samples.map((sample) => entityOneActive(sample.instances))
        ),
        samples,
        entityTwoJobs: timedOf("entityTwo"),
        interactiveJobs: timedOf("interactive"),
        sweep: timedOf("sweep")[0] ?? null,
        entityOneStartsMs,
        entityOneFinishesMs,
        enqueuedKeys: [...enqueuedAt.keys()],
        runsPerKey
      }
    }
  }

  return state
}

function createHandler(run: RunState, instance: number, handlerMs: number): JobHandler {
  return async (job) => {
    const { key, kind } = readJobData(job.data)

    run.onStart(instance, key, kind)

    try {
      await delay(handlerMs)
    } finally {
      run.onFinish(instance, key, kind)
    }
  }
}

// Batched like an invoice run: each business transaction writes its row and enqueues a slice of
// the entity's jobs, all carrying the entity as their group.
async function enqueueBulk(
  arm: QueueArm,
  run: RunState,
  kind: BulkKind,
  jobs: number
): Promise<void> {
  const group = ENTITY_GROUPS[kind]

  for (let first = 0; first < jobs; first += JOBS_PER_TRANSACTION) {
    const keys = Array.from(
      { length: Math.min(JOBS_PER_TRANSACTION, jobs - first) },
      (_, offset) => `${group}-${first + offset}`
    )

    for (const key of keys) run.markEnqueued(key)

    await database.transaction(async (transaction) => {
      await writeBusinessRow(transaction, arm, kind)

      for (const key of keys) {
        await arm.enqueue(transaction, BULK_QUEUE, { key, kind }, { group })
      }
    })
    run.markCommitted(kind, keys.length)
  }
}

async function enqueueOne(
  arm: QueueArm,
  run: RunState,
  queue: string,
  kind: JobKind,
  key: string
): Promise<void> {
  run.markEnqueued(key)
  await database.transaction(async (transaction) => {
    await writeBusinessRow(transaction, arm, kind)
    await arm.enqueue(transaction, queue, { key, kind })
  })
  run.markCommitted(kind, 1)
}

async function writeBusinessRow(
  transaction: BusinessTransaction,
  arm: QueueArm,
  kind: JobKind
): Promise<void> {
  await transaction.insert(businessRows).values({ label: `group fairness ${arm.name} ${kind}` })
}

function readJobData(data: Record<string, unknown>): { key: string; kind: JobKind } {
  const { key, kind } = data

  if (typeof key !== "string" || !isJobKind(kind)) {
    throw new Error("A job arrived without its key or kind")
  }

  return { key, kind }
}

function isJobKind(value: unknown): value is JobKind {
  return (
    value === "entityOne" || value === "entityTwo" || value === "interactive" || value === "sweep"
  )
}

// Every instance is stopped even when one fails to, so a failed stop cannot leave the other's
// connections open into the next test.
async function stopAll(instances: QueueArm[]): Promise<void> {
  const results = await Promise.allSettled(instances.map((instance) => instance.stop()))
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : []
  )

  if (failures.length > 0) throw new AggregateError(failures, "A worker instance failed to stop")
}
