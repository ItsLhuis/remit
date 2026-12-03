import {
  createPostgresBackend,
  type Job,
  type JobProgress,
  type PostgresConnectionOptions,
  type PostgresPoolConfig,
  type PostgresQueueBackend,
  Queue,
  runMigrations,
  Worker
} from "bullmq"

import IORedis from "ioredis"

import { Client } from "pg"

import { createOutboxRelay, insertOutboxRow, type OutboxRelay } from "./outboxRelay"
import {
  type ArmName,
  failOnRecordedErrors,
  type JobHandler,
  type QueueArm,
  requireEnvironmentVariable
} from "./queueArm"
import { type JobData, QUEUE_SPIKE_BULLMQ_SCHEMA } from "./spikeSchemas"

// Never `remit`: arm A shares the test Redis with `lib/jobs/__tests__/queueRoundTrip`, and this
// suite obliterates every queue it opens.
const QUEUE_PREFIX = "remit-spike"

type SpikeQueue = {
  add(name: string, data: JobData, options: { jobId: string }): Promise<unknown>
}

type SpikeWorker = {
  waitUntilReady(): Promise<unknown>
  close(): Promise<void>
}

type Processor = (job: Job<JobData, void>) => Promise<void>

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

// What differs between arms A and B: where BullMQ keeps its state. Everything else, the outbox
// relay included, is shared, so a difference between the two arms is the backend's.
type BullmqBackend = {
  prepare(): Promise<void>
  openQueue(name: string): Promise<SpikeQueue>
  openWorker(name: string, processor: Processor, concurrency: number): SpikeWorker
  close(): Promise<void>
}

export function createBullmqArm(name: Extract<ArmName, "A" | "B">): QueueArm {
  const errors: unknown[] = []
  const backend = name === "A" ? createRedisBackend(errors) : createPostgresQueueBackend(errors)
  const queues = new Map<string, SpikeQueue>()
  const workers: SpikeWorker[] = []
  let relay: OutboxRelay | null = null

  async function getQueue(queue: string): Promise<SpikeQueue> {
    const existing = queues.get(queue)

    if (existing) return existing

    const opened = await backend.openQueue(toQueueName(queue))

    queues.set(queue, opened)

    return opened
  }

  return {
    name,
    async start() {
      await backend.prepare()

      relay = createOutboxRelay(name, async (row) => {
        const queue = await getQueue(row.queue)

        await queue.add(row.queue, row.data, { jobId: row.id })
      })

      await relay.start()
    },
    async enqueue(transaction, queue, data) {
      await insertOutboxRow(transaction, name, queue, data)
    },
    async work(queue, handler, options) {
      const worker = backend.openWorker(
        toQueueName(queue),
        toProcessor(queue, handler),
        options.concurrency
      )

      workers.push(worker)
      await worker.waitUntilReady()
    },
    async stop() {
      await relay?.stop()
      await Promise.all(workers.map((worker) => worker.close()))
      await backend.close()
      failOnRecordedErrors(name, errors)
    }
  }
}

function createRedisBackend(errors: unknown[]): BullmqBackend {
  const redisUrl = requireEnvironmentVariable("REDIS_URL")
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
    async openQueue(queueName) {
      const queue = new Queue<JobData, void>(queueName, { connection: connect() })

      await queue.obliterate({ force: true })
      queues.push(queue)

      return queue
    },
    openWorker(queueName, processor, concurrency) {
      const worker = new Worker<JobData, void>(queueName, processor, {
        connection: connect(),
        concurrency
      })

      worker.on("error", (error) => errors.push(error))

      return worker
    },
    async close() {
      await Promise.all(queues.map((queue) => queue.obliterate({ force: true })))
      await Promise.all(queues.map((queue) => queue.close()))
      await Promise.all(connections.map((connection) => connection.quit()))
    }
  }
}

// Each queue and worker builds its own `pg.Pool` from this config. A pre-built `pg.Pool` cannot be
// passed instead: BullMQ 6.7.6 reads `schema` only from a config object and pins any other
// connection to its default `bullmq` schema.
function createPostgresQueueBackend(errors: unknown[]): BullmqBackend {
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
    async openQueue(queueName) {
      const queue: PostgresQueue = new Queue(queueName, { connection }, createPostgresBackend)

      await queue.waitUntilReady()
      queues.push(queue)

      return queue
    },
    openWorker(queueName, processor, concurrency) {
      const worker: PostgresWorker = new Worker(
        queueName,
        processor,
        { connection, concurrency },
        createPostgresBackend
      )

      worker.on("error", (error) => errors.push(error))

      return worker
    },
    async close() {
      await Promise.all(queues.map((queue) => queue.close()))
    }
  }
}

function toQueueName(queue: string): string {
  return `${QUEUE_PREFIX}-${queue}`
}

function toProcessor(queue: string, handler: JobHandler): Processor {
  return async (job) => {
    if (!job.id) throw new Error(`A job on ${queue} reached its worker without an id`)

    await handler({ id: job.id, queue, data: job.data })
  }
}
