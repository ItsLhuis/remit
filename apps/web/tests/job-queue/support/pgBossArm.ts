import { setTimeout as delay } from "node:timers/promises"

import { sql } from "drizzle-orm"

import { fromDrizzle, type JobWithMetadata, PgBoss, type SendOptions } from "pg-boss"

import { type PublishOutboxRow } from "./outboxRelay"
import {
  failOnRecordedErrors,
  type LeaseSettings,
  type QueueArm,
  type RetryPolicy,
  requireEnvironmentVariable,
  type SpikeJob,
  toKeyedJobId
} from "./queueArm"
import { type JobData, QUEUE_SPIKE_PGBOSS_SCHEMA } from "./spikeSchemas"

// A pg-boss worker that has just finished a job waits its polling interval before fetching again
// unless a NOTIFY wakes it, and only a send notifies: a backlog already queued, or a group slot a
// finished job frees, waits the full interval, 30 s by default while NOTIFY is on. Half a second is
// the shortest interval pg-boss accepts.
const POLLING_INTERVAL_SECONDS = 0.5

// A pg-boss job's name is its queue, so a job enqueued under a name of its own carries that name in
// its payload; the worker takes it back out before the handler sees the data.
const JOB_NAME_FIELD = "jobName"

export type UnservedQueueProbe = {
  stateAfterWait: string | null
  sendToMissingQueue: { outcome: "refused"; reason: string } | { outcome: "accepted" }
}

// `statsIntervalSeconds` is how often an instance refreshes the cached queue counts that
// `getQueueStats` serves. A refresh needs both a monitor and a supervise pass, so it sets both
// intervals; pg-boss's defaults are 60 s each. `lease` gives every queue the instance creates a
// `heartbeatSeconds`, which a worker refreshes every half of it, and sets both intervals to its check
// interval as well: the step that fails a job whose heartbeat has lapsed runs inside a supervise pass
// but only on the queues whose monitor claim is due, so it runs every `monitorIntervalSeconds` at
// best. Without a heartbeat a job a dead worker held is failed only when `expireInSeconds` runs out,
// 15 minutes by default.
export type PgBossArmOptions = {
  statsIntervalSeconds?: number
  lease?: LeaseSettings
}

// `publishOutboxRow` is the publish step of a relay feeding pg-boss from the outbox, as arms A and B
// are fed, outside any business transaction. The outbox id is a UUID, so it serves as the job id,
// and a second publish of one row collapses on the job table's (name, id) key as a keyed send does.
export type PgBossArm = QueueArm & {
  probeUnservedQueue(queue: string, waitMs: number): Promise<UnservedQueueProbe>
  publishOutboxRow: PublishOutboxRow
}

// `useListenNotify` on the instance and `notify` on each queue together let a send wake a worker
// at once instead of at its next poll; the NOTIFY a send issues inside a business transaction is
// delivered only when that transaction commits.
export function createPgBossArm({ statsIntervalSeconds, lease }: PgBossArmOptions = {}): PgBossArm {
  const errors: unknown[] = []
  const boss = new PgBoss({
    connectionString: requireEnvironmentVariable("DATABASE_URL"),
    schema: QUEUE_SPIKE_PGBOSS_SCHEMA,
    useListenNotify: true,
    ...(statsIntervalSeconds === undefined
      ? {}
      : {
          monitorIntervalSeconds: statsIntervalSeconds,
          superviseIntervalSeconds: statsIntervalSeconds
        }),
    ...(lease === undefined
      ? {}
      : {
          monitorIntervalSeconds: lease.checkIntervalMs / 1_000,
          superviseIntervalSeconds: lease.checkIntervalMs / 1_000
        })
  })
  const heartbeat = lease === undefined ? {} : { heartbeatSeconds: lease.leaseMs / 1_000 }
  const createdQueues = new Set<string>()
  const deadLetterQueues = new Map<string, string>()

  boss.on("error", (error) => errors.push(error))

  // pg-boss refuses a send or a worker for a queue that was never created. Created on its own
  // connection, outside any business transaction, so a rollback cannot take the queue with it.
  async function ensureQueue(queue: string): Promise<void> {
    if (createdQueues.has(queue)) return

    await boss.createQueue(queue, { notify: true, ...heartbeat })
    createdQueues.add(queue)
  }

  async function findJob(queue: string, id: string): Promise<JobWithMetadata<JobData> | null> {
    const [job] = await boss.findJobs<JobData>(queue, { id })

    return job ?? null
  }

  return {
    name: "C",
    async start() {
      await boss.start()
    },
    // Retries and retention are queue settings in pg-boss, inherited by every job sent to the queue.
    // It keeps every finished job, completed or failed, for one `deleteAfterSeconds` and has no
    // count cap, so a failed job is kept longer only through its dead letter queue: the final
    // failure copies the job there, and that copy is kept for the dead letter queue's own window.
    async configureQueue(queue, { retry, retention }) {
      if (createdQueues.has(queue))
        throw new Error(`Queue ${queue} was used before it was configured`)

      const deadLetter = `${queue}-exhausted`

      await boss.createQueue(deadLetter, {
        notify: true,
        retryLimit: 0,
        deleteAfterSeconds: retention.failedAgeSeconds,
        retentionSeconds: retention.failedAgeSeconds
      })
      await boss.createQueue(queue, {
        notify: true,
        ...heartbeat,
        ...toRetryOptions(retry),
        deleteAfterSeconds: retention.completedAgeSeconds,
        deadLetter
      })
      createdQueues.add(deadLetter)
      createdQueues.add(queue)
      deadLetterQueues.set(queue, deadLetter)
    },
    // A keyed job is sent with a fixed `id`: the job table's primary key is (name, id) and a send
    // inserts with ON CONFLICT DO NOTHING, so a second send collapses for as long as the first row is
    // kept, whatever its state. `singletonKey` would not do: on a `standard` queue it collapses
    // nothing unless `singletonSeconds` is set as well.
    async enqueue(transaction, queue, data, options) {
      const id = options?.key === undefined ? undefined : toKeyedJobId(options.key)
      const group = options?.group === undefined ? undefined : { id: options.group }
      const payload =
        options?.name === undefined ? data : { ...data, [JOB_NAME_FIELD]: options.name }
      const retry = options?.retry === undefined ? {} : toRetryOptions(options.retry)

      await ensureQueue(queue)
      await boss.send(queue, payload, { ...retry, db: fromDrizzle(transaction, sql), id, group })
    },
    async publishOutboxRow(row) {
      const payload =
        row.jobName === null ? row.data : { ...row.data, [JOB_NAME_FIELD]: row.jobName }
      const retry =
        row.attempts === null
          ? {}
          : toRetryOptions({ attempts: row.attempts, backoffMs: row.backoffMs ?? 0 })
      const group = row.groupId === null ? undefined : { id: row.groupId }

      await ensureQueue(row.queue)
      await boss.send(row.queue, payload, { ...retry, id: row.jobId ?? row.id, group })
    },
    // `groupConcurrency`, unlike `localGroupConcurrency`, counts a group's active jobs in the
    // database, so the cap holds across every instance rather than within one process.
    //
    // pg-boss has no event for a failed attempt: a handler that throws fails the job, and only the
    // handler sees it happen. The failure is caught here, on the way out, and `retryCount` (one more
    // for each attempt, from 0) against `retryLimit` tells the final attempt apart, which is why the
    // jobs are fetched with their metadata. An attempt that fails without returning to the handler,
    // by expiry or a dead worker, is never seen here. The exhausted handler works the dead letter
    // queue instead, which every final failure reaches however it failed.
    async work(queue, handler, options) {
      await ensureQueue(queue)

      const pollingOptions = {
        pollingIntervalSeconds: POLLING_INTERVAL_SECONDS,
        notifyPollingIntervalSeconds: POLLING_INTERVAL_SECONDS
      }

      await boss.work(
        queue,
        {
          ...pollingOptions,
          localConcurrency: options.concurrency,
          groupConcurrency: options.groupConcurrency,
          includeMetadata: true
        },
        async (jobs: JobWithMetadata<JobData>[]) => {
          for (const job of jobs) {
            const spikeJob = toSpikeJob(queue, job.id, job.data, job.createdOn)

            try {
              await handler(spikeJob)
            } catch (error) {
              options.onFailedAttempt?.({
                job: spikeJob,
                attempt: job.retryCount + 1,
                attempts: job.retryLimit + 1,
                isFinal: job.retryCount >= job.retryLimit,
                error
              })

              throw error
            }

            options.onCompleted?.(spikeJob)
          }
        }
      )

      const onExhausted = options.onExhausted

      if (!onExhausted) return

      const deadLetter = deadLetterQueues.get(queue)

      if (!deadLetter) throw new Error(`Queue ${queue} has no dead letter queue to work`)

      await boss.work(
        deadLetter,
        { ...pollingOptions, includeMetadata: true },
        async (jobs: JobWithMetadata<JobData>[]) => {
          for (const job of jobs) {
            await onExhausted(toSpikeJob(queue, job.sourceId ?? job.id, job.data))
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
    // `force` asks for a fresh count, which pg-boss still serves from its cache when the cache is
    // under a minute old.
    async readStateCounts(queue) {
      const [stats] = await boss.getQueueStats(queue, { force: true })

      if (!stats) throw new Error(`Queue ${queue} has no stats`)

      return {
        counts: {
          waiting: stats.readyCount,
          active: stats.activeCount,
          delayed: stats.deferredCount,
          failed: stats.failedCount
        },
        raw: {
          deferredCount: stats.deferredCount,
          queuedCount: stats.queuedCount,
          readyCount: stats.readyCount,
          activeCount: stats.activeCount,
          failedCount: stats.failedCount,
          totalCount: stats.totalCount,
          capturedOn: stats.capturedOn
        }
      }
    },
    async readRetention(queue, jobIds) {
      const completed = await findJob(queue, jobIds.completed)
      const failed = await findJob(queue, jobIds.failed)
      const deadLetter = deadLetterQueues.get(queue)
      const deadLetterCopies = deadLetter ? await boss.findJobs<JobData>(deadLetter) : []
      const deadLetterCopy = deadLetterCopies.find((job) => job.sourceId === jobIds.failed)

      if (!completed || !failed) throw new Error(`A finished job on ${queue} is no longer kept`)

      return {
        completedAgeSeconds: completed.deleteAfterSeconds,
        completedCount: null,
        failedAgeSeconds: deadLetterCopy?.deleteAfterSeconds ?? null,
        failedRecord: "deadLetterCopy",
        raw: {
          completedJobDeleteAfterSeconds: completed.deleteAfterSeconds,
          failedJobState: failed.state,
          failedJobDeleteAfterSeconds: failed.deleteAfterSeconds,
          deadLetterCopyDeleteAfterSeconds: deadLetterCopy?.deleteAfterSeconds ?? null,
          deadLetterCopyKeptUnworkedSeconds: deadLetterCopy
            ? Math.round(
                (deadLetterCopy.keepUntil.getTime() - deadLetterCopy.createdOn.getTime()) / 1000
              )
            : null
        }
      }
    },
    async probeJobId(queue, jobId) {
      await ensureQueue(queue)

      try {
        const storedId = await boss.send(queue, {}, { id: jobId })

        return { outcome: "accepted", storedId: storedId ?? "" }
      } catch (error) {
        return { outcome: "refused", reason: toMessage(error) }
      }
    },
    // A schedule belongs to a queue and is keyed within it, so the six production schedules are six
    // keys on one queue, each sending its key as the job's name. pg-boss takes the six-field pattern
    // as it is: a seconds field of 0 keeps it on the cron pass, which sends at most one job a minute.
    async upsertSchedule(queue, { key, pattern }) {
      await ensureQueue(queue)
      await boss.schedule(queue, pattern, { [JOB_NAME_FIELD]: key }, { tz: "UTC", key })
    },
    async listSchedules(queue, { from, count }) {
      const schedules = await boss.getSchedules(queue)

      return schedules.map((schedule) => ({
        key: schedule.key,
        pattern: schedule.cron,
        timezone: schedule.timezone,
        occurrencesMs: boss
          .previewSchedule(schedule.cron, { tz: schedule.timezone, from, count })
          .map((occurrence) => occurrence.getTime())
      }))
    },
    async removeSchedule(queue, key) {
      await boss.unschedule(queue, key)
    },
    // A queue per job name is how pg-boss is meant to be used, and there a job name nobody handles
    // is a queue nobody works: its job is never fetched, so it never fails.
    async probeUnservedQueue(queue, waitMs) {
      await ensureQueue(queue)

      const id = await boss.send(queue, {})

      await delay(waitMs)

      const job = id ? await findJob(queue, id) : null

      try {
        await boss.send(`${queue}-never-created`, {})

        return { stateAfterWait: job?.state ?? null, sendToMissingQueue: { outcome: "accepted" } }
      } catch (error) {
        return {
          stateAfterWait: job?.state ?? null,
          sendToMissingQueue: { outcome: "refused", reason: toMessage(error) }
        }
      }
    },
    async stop() {
      await boss.stop({ graceful: true })
      failOnRecordedErrors("C", errors)
    }
  }
}

// `retryLimit` counts retries, not attempts. `retryDelay` is whole seconds and, with
// `retryBackoff`, retry n waits between `retryDelay * 2^(n-1)` and twice that.
function toRetryOptions({ attempts, backoffMs }: RetryPolicy): SendOptions {
  if (backoffMs < 1_000 || backoffMs % 1_000 !== 0) {
    throw new Error(`pg-boss takes a retry delay in whole seconds, not ${backoffMs} ms`)
  }

  return { retryLimit: attempts - 1, retryDelay: backoffMs / 1_000, retryBackoff: true }
}

// A job the cron pass sends does not record the occurrence it is for: the pass deduplicates on the
// schedule row's cursor, and the job carries the schedule's data and its creation time alone.
function toSpikeJob(queue: string, id: string, payload: JobData, createdOn?: Date): SpikeJob {
  const { [JOB_NAME_FIELD]: name, ...data } = payload

  return {
    id,
    queue,
    name: typeof name === "string" ? name : queue,
    data,
    createdAt: createdOn?.getTime()
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
