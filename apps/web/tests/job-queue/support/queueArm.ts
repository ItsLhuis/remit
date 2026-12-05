import { createHash } from "node:crypto"

import { type database } from "@/tests/integration/database"

import { type JobData } from "./spikeSchemas"

export type ArmName = "A" | "B" | "C"

export type BusinessTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

// `name` is the job's own name, which is the queue's unless the job was enqueued with another one:
// one queue serving several job names is how `lib/jobs/worker.ts` dispatches. `occurrenceAt` is set
// on a job a schedule created when the back end records the occurrence it was created for, and
// `createdAt` when the back end records when the job was created; both in epoch milliseconds.
export type SpikeJob = {
  id: string
  queue: string
  name: string
  data: JobData
  occurrenceAt?: number
  createdAt?: number
}

export type JobHandler = (job: SpikeJob) => Promise<void>

// Exponential: retry n waits at least `backoffMs * 2^(n-1)`, as BullMQ's exponential backoff does
// and as the floor of pg-boss's jittered one is.
export type RetryPolicy = {
  attempts: number
  backoffMs: number
}

export type RetentionPolicy = {
  completedAgeSeconds: number
  completedCount: number
  failedAgeSeconds: number
}

export type QueuePolicy = {
  retry: RetryPolicy
  retention: RetentionPolicy
}

export type FailedAttempt = {
  job: SpikeJob
  attempt: number
  attempts: number
  isFinal: boolean
  error: unknown
}

// `groupConcurrency` caps how many jobs of one group run at once across every instance, on the
// arms whose back end can enforce it; an arm that cannot accepts the option and ignores it.
// `onFailedAttempt` is called for every attempt that fails, retries included, and `onExhausted`
// once for a job whose final attempt failed, as `lib/jobs/worker.ts` does with BullMQ's `failed`
// event.
export type WorkOptions = {
  concurrency: number
  groupConcurrency?: number
  onCompleted?: (job: SpikeJob) => void
  onFailedAttempt?: (failure: FailedAttempt) => void
  onExhausted?: JobHandler
}

export type EnqueueOptions = {
  key?: string
  group?: string
  name?: string
  retry?: RetryPolicy
}

export type JobCounts = {
  completed: number
  total: number
}

// The states `/api/metrics` reports (`QUEUE_COUNT_STATES` in `lib/jobs/stats.ts`), mapped from each
// back end's own; `raw` is what the back end itself returned.
export type StateCounts = {
  waiting: number
  active: number
  delayed: number
  failed: number
}

export type StateCountsReading = {
  counts: StateCounts
  raw: Record<string, unknown>
}

// Read back from what the back end stored for two finished jobs, never from the policy passed in.
// `null` where the back end has no such setting. `failedRecord` names what holds a failed job for
// `failedAgeSeconds`: the failed job itself, or a copy the back end made of it.
export type RetentionReading = {
  completedAgeSeconds: number | null
  completedCount: number | null
  failedAgeSeconds: number | null
  failedRecord: "failedJob" | "deadLetterCopy"
  raw: Record<string, unknown>
}

export type JobIdProbe =
  { outcome: "refused"; reason: string } | { outcome: "accepted"; storedId: string }

// A repeatable job as `lib/jobs/schedules.ts` registers one: `key` names the schedule and the job it
// creates, and `pattern` is evaluated in UTC.
export type ScheduleDefinition = {
  key: string
  pattern: string
}

// What the back end stored for a schedule, with the occurrences the back end itself computes from it:
// `count` of them, after `from` where the back end can start anywhere and from the stored next
// occurrence where it keeps one.
export type StoredSchedule = {
  key: string
  pattern: string
  timezone: string | null
  occurrencesMs: number[]
}

// How long a job a dead worker held stays claimed before another instance can take it: `leaseMs` is
// BullMQ's `lockDuration` and pg-boss's `heartbeatSeconds`, `checkIntervalMs` how often a live
// instance looks for a lapsed one (BullMQ's `stalledInterval`, pg-boss's `monitorIntervalSeconds`
// and `superviseIntervalSeconds`).
export type LeaseSettings = {
  leaseMs: number
  checkIntervalMs: number
}

// One arm instance owns its own connections, so two instances of one arm stand for two worker
// processes. `enqueue` runs inside the caller's business transaction and must leave nothing behind
// when that transaction rolls back; two enqueues with one `key` must collapse into one job.
// `configureQueue` sets a queue's retries and retention and must run before the queue is first
// used; a queue never configured keeps the back end's defaults. `countJobs` counts every job the
// back end holds for the queue, whatever its state. `probeJobId` adds a job with that exact id
// straight to the back end, bypassing any outbox, and reports whether the back end took it.
export type QueueArm = {
  name: ArmName
  start(): Promise<void>
  configureQueue(queue: string, policy: QueuePolicy): Promise<void>
  enqueue(
    transaction: BusinessTransaction,
    queue: string,
    data: JobData,
    options?: EnqueueOptions
  ): Promise<void>
  work(queue: string, handler: JobHandler, options: WorkOptions): Promise<void>
  countJobs(queue: string): Promise<JobCounts>
  readStateCounts(queue: string): Promise<StateCountsReading>
  readRetention(
    queue: string,
    jobIds: { completed: string; failed: string }
  ): Promise<RetentionReading>
  probeJobId(queue: string, jobId: string): Promise<JobIdProbe>
  upsertSchedule(queue: string, schedule: ScheduleDefinition): Promise<void>
  listSchedules(
    queue: string,
    occurrences: { from: Date; count: number }
  ): Promise<StoredSchedule[]>
  removeSchedule(queue: string, key: string): Promise<void>
  stop(): Promise<void>
}

// A name-based UUID (version 8 over SHA-256), so one key gives one job id every arm accepts: pg-boss
// takes only a UUID, and BullMQ refuses an id with a colon or made only of digits, which a UUID never
// is.
export function toKeyedJobId(key: string): string {
  const hex = createHash("sha256").update(key).digest("hex")
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16)

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32)
  ].join("-")
}

export function requireEnvironmentVariable(name: string): string {
  const value = process.env[name]

  if (!value) throw new Error(`${name} is not set; run the suite through its Vitest configuration`)

  return value
}

export function failOnRecordedErrors(arm: ArmName, errors: unknown[]): void {
  if (errors.length > 0) {
    throw new AggregateError(errors, `Arm ${arm} reported ${errors.length} background error(s)`)
  }
}
