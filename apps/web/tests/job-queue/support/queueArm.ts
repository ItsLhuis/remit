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

export type WorkOptions = {
  concurrency: number
}

// One arm instance owns its own connections, so two instances of one arm stand for two worker
// processes. `enqueue` runs inside the caller's business transaction and must leave nothing behind
// when that transaction rolls back.
export type QueueArm = {
  name: ArmName
  start(): Promise<void>
  enqueue(transaction: BusinessTransaction, queue: string, data: JobData): Promise<void>
  work(queue: string, handler: JobHandler, options: WorkOptions): Promise<void>
  stop(): Promise<void>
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
