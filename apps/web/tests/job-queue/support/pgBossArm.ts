import { sql } from "drizzle-orm"

import { fromDrizzle, PgBoss } from "pg-boss"

import {
  failOnRecordedErrors,
  type QueueArm,
  requireEnvironmentVariable,
  toKeyedJobId
} from "./queueArm"
import { type JobData, QUEUE_SPIKE_PGBOSS_SCHEMA } from "./spikeSchemas"

// A pg-boss worker that has just finished a job waits its polling interval before fetching again
// unless a NOTIFY wakes it, and only a send notifies: a backlog already queued, or a group slot a
// finished job frees, waits the full interval, 30 s by default while NOTIFY is on. Half a second is
// the shortest interval pg-boss accepts.
const POLLING_INTERVAL_SECONDS = 0.5

// `useListenNotify` on the instance and `notify` on each queue together let a send wake a worker
// at once instead of at its next poll; the NOTIFY a send issues inside a business transaction is
// delivered only when that transaction commits.
export function createPgBossArm(): QueueArm {
  const errors: unknown[] = []
  const boss = new PgBoss({
    connectionString: requireEnvironmentVariable("DATABASE_URL"),
    schema: QUEUE_SPIKE_PGBOSS_SCHEMA,
    useListenNotify: true
  })
  const createdQueues = new Set<string>()

  boss.on("error", (error) => errors.push(error))

  // pg-boss refuses a send or a worker for a queue that was never created. Created on its own
  // connection, outside any business transaction, so a rollback cannot take the queue with it.
  async function ensureQueue(queue: string): Promise<void> {
    if (createdQueues.has(queue)) return

    await boss.createQueue(queue, { notify: true })
    createdQueues.add(queue)
  }

  return {
    name: "C",
    async start() {
      await boss.start()
    },
    // A keyed job is sent with a fixed `id`: the job table's primary key is (name, id) and a send
    // inserts with ON CONFLICT DO NOTHING, so a second send collapses for as long as the first row is
    // kept, whatever its state. `singletonKey` would not do: on a `standard` queue it collapses
    // nothing unless `singletonSeconds` is set as well.
    async enqueue(transaction, queue, data, options) {
      const id = options?.key === undefined ? undefined : toKeyedJobId(options.key)
      const group = options?.group === undefined ? undefined : { id: options.group }

      await ensureQueue(queue)
      await boss.send(queue, data, { db: fromDrizzle(transaction, sql), id, group })
    },
    // `groupConcurrency`, unlike `localGroupConcurrency`, counts a group's active jobs in the
    // database, so the cap holds across every instance rather than within one process.
    async work(queue, handler, options) {
      await ensureQueue(queue)
      await boss.work<JobData>(
        queue,
        {
          localConcurrency: options.concurrency,
          groupConcurrency: options.groupConcurrency,
          pollingIntervalSeconds: POLLING_INTERVAL_SECONDS,
          notifyPollingIntervalSeconds: POLLING_INTERVAL_SECONDS
        },
        async (jobs) => {
          for (const job of jobs) {
            await handler({ id: job.id, queue, data: job.data })
          }
        }
      )
    },
    async countJobs(queue) {
      await ensureQueue(queue)

      const jobs = await boss.findJobs(queue, { limit: 100_000 })

      return {
        completed: jobs.filter((job) => job.state === "completed").length,
        total: jobs.length
      }
    },
    async stop() {
      await boss.stop({ graceful: true })
      failOnRecordedErrors("C", errors)
    }
  }
}
