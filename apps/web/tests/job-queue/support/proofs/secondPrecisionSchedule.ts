import { setTimeout as delay } from "node:timers/promises"

import { PgBoss } from "pg-boss"

import { failOnRecordedErrors, requireEnvironmentVariable } from "../queueArm"
import { QUEUE_SPIKE_PGBOSS_SCHEMA } from "../spikeSchemas"

const QUEUE = "second-precision"

export const SECOND_PRECISION_PATTERN = "*/5 * * * * *"

export const OCCURRENCE_INTERVAL_MS = 5_000

export const OBSERVATION_MS = 16_000

// Both in the database's clock, epoch milliseconds: `registeredAt` is the schedule row's creation,
// which is also the cursor pg-boss sends occurrences after, and `jobsCreatedAt` holds every job the
// queue held at the end of the observation, oldest first.
export type SecondPrecisionScheduleResult = {
  registeredAt: number
  jobsCreatedAt: number[]
}

// The schedule is written by an instance that runs no cron pass, before the one that does starts.
// A pass caches the second-precision schedules it reads for its lease, `cronMonitorIntervalSeconds`
// (30 s by default), and `schedule()` does not refresh that cache, so a schedule written after a
// running instance's first pass would send nothing until its next one. No worker takes the jobs, so
// the queue still holds every one sent when it is read.
export async function runSecondPrecisionSchedule(): Promise<SecondPrecisionScheduleResult> {
  const errors: unknown[] = []
  const options = {
    connectionString: requireEnvironmentVariable("DATABASE_URL"),
    schema: QUEUE_SPIKE_PGBOSS_SCHEMA
  }
  const registrar = new PgBoss({ ...options, schedule: false, supervise: false })
  const scheduler = new PgBoss(options)

  registrar.on("error", (error) => errors.push(error))
  scheduler.on("error", (error) => errors.push(error))

  try {
    await registrar.start()
    await registrar.createQueue(QUEUE)
    await registrar.schedule(QUEUE, SECOND_PRECISION_PATTERN, null, {
      tz: "UTC",
      precision: "second"
    })

    const schedule = await registrar.getSchedule(QUEUE)

    if (!schedule) throw new Error(`The schedule on ${QUEUE} was not stored`)

    await scheduler.start()
    await delay(OBSERVATION_MS)

    const jobs = await scheduler.findJobs(QUEUE)

    return {
      registeredAt: schedule.createdOn.getTime(),
      jobsCreatedAt: jobs.map((job) => job.createdOn.getTime()).toSorted((a, b) => a - b)
    }
  } finally {
    await registrar.stop({ graceful: true })
    await scheduler.stop({ graceful: true })
    failOnRecordedErrors(errors)
  }
}
