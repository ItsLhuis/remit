import { eq, sql } from "drizzle-orm"

import { database } from "@/tests/integration/database"

import { scheduledJobStats } from "./spikeSchemas"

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

// One upsert per outcome, so two workers recording at once each add their run.
export function createScheduledJobStatsStore(): ScheduledJobStatsStore {
  return {
    async clear() {
      await database.delete(scheduledJobStats)
    },
    async record(job, outcome, finishedAtMs) {
      const finishedAt = new Date(finishedAtMs)
      const isCompleted = outcome === "completed"

      await database
        .insert(scheduledJobStats)
        .values({
          job,
          completed: isCompleted ? 1 : 0,
          failed: isCompleted ? 0 : 1,
          lastSuccessAt: isCompleted ? finishedAt : null
        })
        .onConflictDoUpdate({
          target: scheduledJobStats.job,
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
        .where(eq(scheduledJobStats.job, job))

      return {
        completed: row?.completed ?? 0,
        failed: row?.failed ?? 0,
        lastSuccessAt: row?.lastSuccessAt ? Math.floor(row.lastSuccessAt.getTime() / 1000) : null
      }
    },
    async close() {}
  }
}
