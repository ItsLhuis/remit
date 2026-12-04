import { createHash } from "node:crypto"

import { type database } from "@/tests/integration/database"

import { type JobData } from "./spikeSchemas"

export type ArmName = "A" | "B" | "C"

export type BusinessTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

export type SpikeJob = {
  id: string
  queue: string
  data: JobData
}

export type JobHandler = (job: SpikeJob) => Promise<void>

// `groupConcurrency` caps how many jobs of one group run at once across every instance, on the
// arms whose back end can enforce it; an arm that cannot accepts the option and ignores it.
export type WorkOptions = {
  concurrency: number
  groupConcurrency?: number
}

export type EnqueueOptions = {
  key?: string
  group?: string
}

export type JobCounts = {
  completed: number
  total: number
}

// One arm instance owns its own connections, so two instances of one arm stand for two worker
// processes. `enqueue` runs inside the caller's business transaction and must leave nothing behind
// when that transaction rolls back; two enqueues with one `key` must collapse into one job.
// `countJobs` counts every job the back end holds for the queue, whatever its state.
export type QueueArm = {
  name: ArmName
  start(): Promise<void>
  enqueue(
    transaction: BusinessTransaction,
    queue: string,
    data: JobData,
    options?: EnqueueOptions
  ): Promise<void>
  work(queue: string, handler: JobHandler, options: WorkOptions): Promise<void>
  countJobs(queue: string): Promise<JobCounts>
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
