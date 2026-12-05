import { and, eq, sql } from "drizzle-orm"

import IORedis from "ioredis"

import { database } from "@/tests/integration/database"

import { type ArmName, requireEnvironmentVariable } from "./queueArm"
import { scheduledJobStats } from "./spikeSchemas"

// Never `remit:metrics:scheduled_jobs`, the hash `lib/jobs/stats.ts` keeps: arm A shares the test
// Redis with that module's own integration test.
const SCHEDULED_JOB_STATS_KEY = "remit-spike:metrics:scheduled_jobs"

export type ScheduledJobOutcome = "completed" | "failed"

// `lastSuccessAt` is in whole seconds, as `lib/jobs/stats.ts` stores and reads it.
export type ScheduledJobStatsReading = {
  completed: number
  failed: number
  lastSuccessAt: number | null
}

// The worker records, and a process that runs no worker reads through a store of its own.
export type ScheduledJobStatsStore = {
  clear(): Promise<void>
  record(job: string, outcome: ScheduledJobOutcome, finishedAtMs: number): Promise<void>
  read(job: string): Promise<ScheduledJobStatsReading>
  close(): Promise<void>
}

// Arm A keeps the stats in a Redis hash as production does; arms B and C, which must run without
// Redis, keep them in a Postgres table.
export function createScheduledJobStatsStore(arm: ArmName): ScheduledJobStatsStore {
  return arm === "A" ? createRedisStatsStore() : createPostgresStatsStore(arm)
}

function createRedisStatsStore(): ScheduledJobStatsStore {
  const redis = new IORedis(requireEnvironmentVariable("REDIS_URL"), { maxRetriesPerRequest: null })

  return {
    async clear() {
      await redis.del(SCHEDULED_JOB_STATS_KEY)
    },
    async record(job, outcome, finishedAtMs) {
      const transaction = redis.multi().hincrby(SCHEDULED_JOB_STATS_KEY, `${job}:${outcome}`, 1)

      if (outcome === "completed") {
        transaction.hset(
          SCHEDULED_JOB_STATS_KEY,
          `${job}:last_success`,
          Math.floor(finishedAtMs / 1000)
        )
      }

      await transaction.exec()
    },
    async read(job) {
      const fields = await redis.hgetall(SCHEDULED_JOB_STATS_KEY)
      const lastSuccess = fields[`${job}:last_success`]

      return {
        completed: Number(fields[`${job}:completed`] ?? 0),
        failed: Number(fields[`${job}:failed`] ?? 0),
        lastSuccessAt: lastSuccess === undefined ? null : Number(lastSuccess)
      }
    },
    async close() {
      await redis.quit()
    }
  }
}

// One upsert per outcome, so two workers recording at once each add their run.
function createPostgresStatsStore(arm: ArmName): ScheduledJobStatsStore {
  return {
    async clear() {
      await database.delete(scheduledJobStats).where(eq(scheduledJobStats.arm, arm))
    },
    async record(job, outcome, finishedAtMs) {
      const finishedAt = new Date(finishedAtMs)
      const isCompleted = outcome === "completed"

      await database
        .insert(scheduledJobStats)
        .values({
          arm,
          job,
          completed: isCompleted ? 1 : 0,
          failed: isCompleted ? 0 : 1,
          lastSuccessAt: isCompleted ? finishedAt : null
        })
        .onConflictDoUpdate({
          target: [scheduledJobStats.arm, scheduledJobStats.job],
          set: isCompleted
            ? {
                completed: sql`${scheduledJobStats.completed} + 1`,
                lastSuccessAt: finishedAt
              }
            : { failed: sql`${scheduledJobStats.failed} + 1` }
        })
    },
    async read(job) {
      const [row] = await database
        .select()
        .from(scheduledJobStats)
        .where(and(eq(scheduledJobStats.arm, arm), eq(scheduledJobStats.job, job)))

      return {
        completed: row?.completed ?? 0,
        failed: row?.failed ?? 0,
        lastSuccessAt: row?.lastSuccessAt ? Math.floor(row.lastSuccessAt.getTime() / 1000) : null
      }
    },
    async close() {}
  }
}
