import { sql } from "drizzle-orm"

import { fromDrizzle, PgBoss } from "pg-boss"

import { failOnRecordedErrors, type QueueArm, requireEnvironmentVariable } from "./queueArm"
import { type JobData, QUEUE_SPIKE_PGBOSS_SCHEMA } from "./spikeSchemas"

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
    async enqueue(transaction, queue, data) {
      await ensureQueue(queue)
      await boss.send(queue, data, { db: fromDrizzle(transaction, sql) })
    },
    async work(queue, handler, options) {
      await ensureQueue(queue)
      await boss.work<JobData>(queue, { localConcurrency: options.concurrency }, async (jobs) => {
        for (const job of jobs) {
          await handler({ id: job.id, queue, data: job.data })
        }
      })
    },
    async stop() {
      await boss.stop({ graceful: true })
      failOnRecordedErrors("C", errors)
    }
  }
}
