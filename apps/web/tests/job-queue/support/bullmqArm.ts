import {
  createPostgresBackend,
  getNextMillis,
  type Job,
  type JobProgress,
  type JobSchedulerJson,
  type JobsOptions,
  type JobType,
  type PostgresConnectionOptions,
  type PostgresPoolConfig,
  type PostgresQueueBackend,
  Queue,
  runMigrations,
  Worker
} from "bullmq"

import IORedis from "ioredis"

import { Client } from "pg"

import { isFinalJobAttempt } from "@/lib/jobs/attempts"

import {
  createOutboxRelay,
  insertOutboxRow,
  type OutboxRelay,
  type PublishOutboxRow
} from "./outboxRelay"
import {
  type ArmName,
  failOnRecordedErrors,
  type JobCounts,
  type JobHandler,
  type LeaseSettings,
  type QueueArm,
  type QueuePolicy,
  requireEnvironmentVariable,
  type SpikeJob,
  type StateCounts,
  type StoredSchedule,
  toKeyedJobId,
  type WorkOptions
} from "./queueArm"
import { type JobData, QUEUE_SPIKE_BULLMQ_SCHEMA } from "./spikeSchemas"

// Never `remit`: arm A shares the test Redis with `lib/jobs/__tests__/queueRoundTrip`, and this
// suite obliterates every queue it opens.
const QUEUE_PREFIX = "remit-spike"

// `QUEUE_COUNT_STATES` in `lib/jobs/stats.ts`, plus `completed` for the record.
const COUNTED_STATES: JobType[] = [
  "waiting",
  "active",
  "delayed",
  "prioritized",
  "waiting-children",
  "failed",
  "completed"
]

type SpikeQueue = {
  add(name: string, data: JobData, options?: JobsOptions): Promise<{ id?: string }>
  getJob(jobId: string): Promise<{ opts: JobsOptions } | undefined>
  getJobCounts(...types: JobType[]): Promise<Record<string, number>>
  upsertJobScheduler(
    jobSchedulerId: string,
    repeatOptions: { pattern: string; tz: string },
    template: { name: string }
  ): Promise<unknown>
  getJobSchedulers(): Promise<JobSchedulerJson<JobData>[]>
  removeJobScheduler(jobSchedulerId: string): Promise<boolean>
}

type SpikeWorker = {
  waitUntilReady(): Promise<unknown>
  close(): Promise<void>
}

type Processor = (job: Job<JobData, void>) => Promise<void>

// What `lib/jobs/worker.ts` listens to: `failed` fires for every attempt, retries included.
type WorkerListeners = {
  completed(job: Job<JobData, void>): void
  failed(job: Job<JobData, void> | undefined, error: Error): void
}

// Built with a backend factory, a BullMQ queue or worker infers `any` for its job data, so every
// type argument is spelled out.
type PostgresQueue = Queue<
  JobData,
  void,
  string,
  JobData,
  void,
  string,
  PostgresQueueBackend,
  PostgresConnectionOptions
>

type PostgresWorker = Worker<
  JobData,
  void,
  string,
  PostgresQueueBackend,
  JobProgress,
  PostgresConnectionOptions
>

type OpenQueueOptions = {
  defaultJobOptions?: JobsOptions
  clearsQueue: boolean
}

type WorkerLeaseOptions = {
  lockDuration?: number
  stalledInterval?: number
}

// What differs between arms A and B: where BullMQ keeps its state. Everything else, the outbox
// relay included, is shared, so a difference between the two arms is the backend's.
type BullmqBackend = {
  prepare(): Promise<void>
  openQueue(name: string, options?: OpenQueueOptions): Promise<SpikeQueue>
  openWorker(
    name: string,
    processor: Processor,
    concurrency: number,
    listeners?: WorkerListeners
  ): SpikeWorker
  close(): Promise<void>
}

export type BullmqArmName = Extract<ArmName, "A" | "B">

// `clearsQueues: false` is for an instance that reads queues another instance works: it neither
// obliterates a queue when it opens it nor when it stops. `lease` sets every worker's
// `lockDuration` and `stalledInterval`; BullMQ's defaults are 30 s each.
export type BullmqArmOptions = {
  startsRelay?: boolean
  clearsQueues?: boolean
  lease?: LeaseSettings
}

// `publishOutboxRow` is the relay's publish step on its own, so a caller that runs the relay's
// steps by hand, or starts its own relay, publishes exactly as the arm's relay would.
export type BullmqArm = QueueArm & {
  publishOutboxRow: PublishOutboxRow
}

export function createBullmqArm(
  name: BullmqArmName,
  { startsRelay = true, clearsQueues = true, lease }: BullmqArmOptions = {}
): BullmqArm {
  const errors: unknown[] = []
  const backend = createBullmqBackend(name, errors, lease)
  const queues = new Map<string, Promise<SpikeQueue>>()
  const policies = new Map<string, QueuePolicy>()
  const workers: SpikeWorker[] = []
  let relay: OutboxRelay | null = null

  // Memoised as a promise, so the relay and a caller opening one queue at once share one open.
  function getQueue(queue: string): Promise<SpikeQueue> {
    const existing = queues.get(queue)

    if (existing) return existing

    const policy = policies.get(queue)
    const opened = backend.openQueue(toQueueName(queue), {
      defaultJobOptions: policy ? toDefaultJobOptions(policy) : undefined,
      clearsQueue: clearsQueues
    })

    queues.set(queue, opened)

    return opened
  }

  // The row's `groupId` is not passed on: open-source BullMQ's add takes no group (group
  // concurrency is BullMQ Pro's), so a group's jobs reach the queue as ordinary jobs.
  async function publishOutboxRow(row: Parameters<PublishOutboxRow>[0]): Promise<void> {
    const queue = await getQueue(row.queue)
    const retryOverride =
      row.attempts === null
        ? {}
        : {
            attempts: row.attempts,
            backoff: { type: "exponential", delay: row.backoffMs ?? 0 }
          }

    await queue.add(row.jobName ?? row.queue, row.data, {
      ...retryOverride,
      jobId: row.jobId ?? row.id
    })
  }

  // As `settleFailedAttempt` in `lib/jobs/worker.ts`: the exhausted handler runs from the `failed`
  // event of the attempt that reaches the budget, and what it throws is recorded, never rethrown.
  function settleFailedAttempt(
    queue: string,
    job: Job<JobData, void>,
    error: Error,
    options: WorkOptions
  ): void {
    const spikeJob = toSpikeJob(queue, job)
    const isFinal = isFinalJobAttempt(job.attemptsMade, job.opts.attempts)

    options.onFailedAttempt?.({
      job: spikeJob,
      attempt: job.attemptsMade,
      attempts: job.opts.attempts ?? 1,
      isFinal,
      error
    })

    if (isFinal && options.onExhausted) {
      options.onExhausted(spikeJob).catch((exhaustedError: unknown) => errors.push(exhaustedError))
    }
  }

  return {
    name,
    publishOutboxRow,
    async start() {
      await backend.prepare()

      if (!startsRelay) return

      relay = createOutboxRelay(name, publishOutboxRow)
      await relay.start()
    },
    async configureQueue(queue, policy) {
      if (queues.has(queue)) throw new Error(`Queue ${queue} was opened before it was configured`)

      policies.set(queue, policy)
    },
    async enqueue(transaction, queue, data, options) {
      await insertOutboxRow(transaction, name, queue, data, {
        jobId: options?.key === undefined ? null : toKeyedJobId(options.key),
        groupId: options?.group ?? null,
        jobName: options?.name ?? null,
        attempts: options?.retry?.attempts ?? null,
        backoffMs: options?.retry?.backoffMs ?? null
      })
    },
    // `groupConcurrency` is ignored: an open-source BullMQ worker has no group option, and no
    // allocator is built on top of it.
    //
    // The queue is opened, and so cleared, before its worker starts: a worker started first would
    // pick up jobs an earlier run left in Redis and lose them mid-attempt to the clearing.
    async work(queue, handler, options) {
      if (clearsQueues) await getQueue(queue)

      const worker = backend.openWorker(
        toQueueName(queue),
        toProcessor(queue, handler),
        options.concurrency,
        {
          completed: (job) => options.onCompleted?.(toSpikeJob(queue, job)),
          failed: (job, error) => {
            if (job) settleFailedAttempt(queue, job, error, options)
          }
        }
      )

      workers.push(worker)
      await worker.waitUntilReady()
    },
    async countJobs(queue) {
      const counts = await (await getQueue(queue)).getJobCounts()

      return toJobCounts(counts)
    },
    async readStateCounts(queue) {
      const raw = await (await getQueue(queue)).getJobCounts(...COUNTED_STATES)

      return { counts: toStateCounts(raw), raw }
    },
    async readRetention(queue, jobIds) {
      const opened = await getQueue(queue)
      const completed = await opened.getJob(jobIds.completed)
      const failed = await opened.getJob(jobIds.failed)

      if (!completed || !failed) throw new Error(`A finished job on ${queue} is no longer kept`)

      const keepCompleted = toKeepJobs(completed.opts.removeOnComplete)
      const keepFailed = toKeepJobs(failed.opts.removeOnFail)

      return {
        completedAgeSeconds: keepCompleted.age ?? null,
        completedCount: keepCompleted.count ?? null,
        failedAgeSeconds: keepFailed.age ?? null,
        failedRecord: "failedJob",
        raw: {
          removeOnComplete: completed.opts.removeOnComplete,
          removeOnFail: failed.opts.removeOnFail
        }
      }
    },
    async probeJobId(queue, jobId) {
      try {
        const job = await (await getQueue(queue)).add(queue, {}, { jobId })

        return { outcome: "accepted", storedId: job.id ?? "" }
      } catch (error) {
        return {
          outcome: "refused",
          reason: error instanceof Error ? error.message : String(error)
        }
      }
    },
    // As `registerRepeatableJobs` in `lib/jobs/schedules.ts`: the scheduler's id is the job's name.
    async upsertSchedule(queue, { key, pattern }) {
      await (await getQueue(queue)).upsertJobScheduler(key, { pattern, tz: "UTC" }, { name: key })
    },
    // BullMQ stores one next occurrence per scheduler, so `from` is not used: the walk starts at the
    // stored `next` and goes on through `getNextMillis`, the strategy the scheduler itself calls to
    // move to the occurrence after.
    async listSchedules(queue, { count }) {
      const schedulers = await (await getQueue(queue)).getJobSchedulers()

      return schedulers.map((scheduler) => toStoredSchedule(scheduler, count))
    },
    async removeSchedule(queue, key) {
      await (await getQueue(queue)).removeJobScheduler(key)
    },
    async stop() {
      await relay?.stop()
      await Promise.all(workers.map((worker) => worker.close()))
      await backend.close()
      failOnRecordedErrors(name, errors)
    }
  }
}

export function createBullmqBackend(
  name: BullmqArmName,
  errors: unknown[],
  lease?: LeaseSettings
): BullmqBackend {
  const workerOptions = toWorkerLeaseOptions(lease)

  return name === "A"
    ? createRedisBackend(errors, workerOptions)
    : createPostgresQueueBackend(errors, workerOptions)
}

function createRedisBackend(errors: unknown[], workerOptions: WorkerLeaseOptions): BullmqBackend {
  const redisUrl = requireEnvironmentVariable("REDIS_URL")
  const clearedQueues: Queue<JobData, void>[] = []
  const queues: Queue<JobData, void>[] = []
  const connections: IORedis[] = []

  // BullMQ's blocking worker commands must never be abandoned, which ioredis does after
  // `maxRetriesPerRequest` attempts unless it is null (as `lib/jobs/connection.ts` sets it).
  function connect(): IORedis {
    const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null })

    connection.on("error", (error) => errors.push(error))
    connections.push(connection)

    return connection
  }

  return {
    async prepare() {},
    // Obliterated on open as well as on close, so jobs an interrupted run left in Redis never
    // reach this run's handlers.
    async openQueue(queueName, options = { clearsQueue: true }) {
      const queue = new Queue<JobData, void>(queueName, {
        connection: connect(),
        defaultJobOptions: options.defaultJobOptions
      })

      queues.push(queue)

      if (options.clearsQueue) {
        await queue.obliterate({ force: true })
        clearedQueues.push(queue)
      }

      return queue
    },
    openWorker(queueName, processor, concurrency, listeners) {
      const worker = new Worker<JobData, void>(queueName, processor, {
        ...workerOptions,
        connection: connect(),
        concurrency
      })

      worker.on("error", (error) => errors.push(error))

      if (listeners) {
        worker.on("completed", listeners.completed)
        worker.on("failed", listeners.failed)
      }

      return worker
    },
    async close() {
      await Promise.all(clearedQueues.map((queue) => queue.obliterate({ force: true })))
      await Promise.all(queues.map((queue) => queue.close()))
      await Promise.all(connections.map((connection) => connection.quit()))
    }
  }
}

// Each queue and worker builds its own `pg.Pool` from this config. A pre-built `pg.Pool` cannot be
// passed instead: BullMQ 6.7.6 reads `schema` only from a config object and pins any other
// connection to its default `bullmq` schema.
function createPostgresQueueBackend(
  errors: unknown[],
  workerOptions: WorkerLeaseOptions
): BullmqBackend {
  const connection: PostgresPoolConfig = {
    connectionString: requireEnvironmentVariable("DATABASE_URL"),
    schema: QUEUE_SPIKE_BULLMQ_SCHEMA
  }
  const queues: PostgresQueue[] = []

  return {
    // Migrated once up front: a backend built without `migrate: true` only reads the schema
    // version and throws when the schema has never been migrated.
    async prepare() {
      const migrator = new Client({ connectionString: connection.connectionString })

      await migrator.connect()

      try {
        await runMigrations(migrator, QUEUE_SPIKE_BULLMQ_SCHEMA)
      } finally {
        await migrator.end()
      }
    },
    async openQueue(queueName, options) {
      const queue: PostgresQueue = new Queue(
        queueName,
        { connection, defaultJobOptions: options?.defaultJobOptions },
        createPostgresBackend
      )

      await queue.waitUntilReady()
      queues.push(queue)

      return queue
    },
    openWorker(queueName, processor, concurrency, listeners) {
      const worker: PostgresWorker = new Worker(
        queueName,
        processor,
        { ...workerOptions, connection, concurrency },
        createPostgresBackend
      )

      worker.on("error", (error) => errors.push(error))

      if (listeners) {
        worker.on("completed", listeners.completed)
        worker.on("failed", listeners.failed)
      }

      return worker
    },
    async close() {
      await Promise.all(queues.map((queue) => queue.close()))
    }
  }
}

export function toQueueName(queue: string): string {
  return `${QUEUE_PREFIX}-${queue}`
}

// `DEFAULT_JOB_OPTIONS` in `lib/jobs/queue.ts`, with the policy's numbers.
function toDefaultJobOptions({ retry, retention }: QueuePolicy): JobsOptions {
  return {
    attempts: retry.attempts,
    backoff: { type: "exponential", delay: retry.backoffMs },
    removeOnComplete: { age: retention.completedAgeSeconds, count: retention.completedCount },
    removeOnFail: { age: retention.failedAgeSeconds }
  }
}

function toProcessor(queue: string, handler: JobHandler): Processor {
  return async (job) => handler(toSpikeJob(queue, job))
}

// A scheduler's job carries the occurrence it was created for as `prevMillis`, the value its id
// (`repeat:<scheduler>:<millis>`) is built from.
function toSpikeJob(queue: string, job: Job<JobData, void>): SpikeJob {
  if (!job.id) throw new Error(`A job on ${queue} reached its worker without an id`)

  const occurrenceAt = job.repeatJobKey ? job.opts.prevMillis : undefined

  return { id: job.id, queue, name: job.name, data: job.data, occurrenceAt }
}

function toStoredSchedule(scheduler: JobSchedulerJson<JobData>, count: number): StoredSchedule {
  const pattern = scheduler.pattern ?? ""
  const timezone = scheduler.tz ?? null
  const occurrencesMs: number[] = []
  let next = scheduler.next

  while (next !== undefined && occurrencesMs.length < count) {
    occurrencesMs.push(next)
    next = getNextMillis(next, { pattern, tz: timezone ?? undefined })
  }

  return { key: scheduler.key, pattern, timezone, occurrencesMs }
}

function toWorkerLeaseOptions(lease: LeaseSettings | undefined): WorkerLeaseOptions {
  return lease ? { lockDuration: lease.leaseMs, stalledInterval: lease.checkIntervalMs } : {}
}

function toJobCounts(counts: Record<string, number>): JobCounts {
  return {
    completed: counts.completed ?? 0,
    total: Object.values(counts).reduce((sum, count) => sum + count, 0)
  }
}

// BullMQ's `wait` state is what `/api/metrics` calls waiting; `prioritized` jobs are waiting too.
function toStateCounts(counts: Record<string, number>): StateCounts {
  return {
    waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
    active: counts.active ?? 0,
    delayed: counts.delayed ?? 0,
    failed: counts.failed ?? 0
  }
}

// `true` keeps nothing and `false` or nothing keeps everything; a number is a count.
function toKeepJobs(option: JobsOptions["removeOnComplete"]): { age?: number; count?: number } {
  if (option === undefined || option === false) return {}

  if (option === true) return { count: 0 }

  if (typeof option === "number") return { count: option }

  return option
}
