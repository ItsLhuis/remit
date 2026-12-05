import { type ChildProcess, spawn } from "node:child_process"
import { createRequire } from "node:module"
import { performance } from "node:perf_hooks"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

import { vi } from "vitest"

import { database } from "@/tests/integration/database"

import { createArm } from "../arms"
import {
  type ArmName,
  type JobCounts,
  type LeaseSettings,
  type QueueArm,
  type ScheduleDefinition,
  type SpikeJob,
  type StoredSchedule
} from "../queueArm"
import { type JobData } from "../spikeSchemas"

import { BACKOFF_BASE_MS, DEFAULT_ATTEMPTS, PRODUCTION_RETENTION } from "./workerBehaviours"

const WAIT_INTERVAL_MS = 50
const SETTLE_TIMEOUT_MS = 90_000

// `REPEATABLE_JOBS` in `lib/jobs/schedules.ts`, copied rather than imported: that module reaches the
// production queue and its Redis connection. A change there must be made here as well.
export const PRODUCTION_SCHEDULES: readonly ScheduleDefinition[] = [
  { key: "backup.run.sweep", pattern: "0 0 1 * * *" },
  { key: "recurring.schedule.sweep", pattern: "0 0 2 * * *" },
  { key: "invoice.overdue.sweep", pattern: "0 15 2 * * *" },
  { key: "invoice.reminder.sweep", pattern: "0 0 8 * * *" },
  { key: "retention.purge.sweep", pattern: "0 30 2 * * *" },
  { key: "storage.deletion.sweep", pattern: "0 45 * * * *" }
]

// A schedule the first boot registers and the code then drops, as a renamed or retired job would be.
export const RETIRED_SCHEDULE: ScheduleDefinition = {
  key: "retired.sweep",
  pattern: "0 0 3 * * *"
}

export const OCCURRENCES_COMPARED = 5

// Every minute on the minute: six fields with the seconds at 0, as production's are, and the
// shortest such pattern. pg-boss sends at most one job a minute for it.
export const LIVE_SCHEDULE: ScheduleDefinition = {
  key: "live.sweep",
  pattern: "0 * * * * *"
}

export const LIVE_OCCURRENCES = 2

// An occurrence stays due in pg-boss for 60 s after it, and a pass inside that window could send it
// a second time; waiting it out, plus a poll, gives a duplicate every chance to show.
const DUE_WINDOW_MS = 60_000
const DUPLICATE_GRACE_MS = 2_000

// Test-sized and far under the 5-minute ceiling. BullMQ's defaults are 30 s each; pg-boss refuses a
// heartbeat under 10 s.
export const DECLARED_LEASES: Record<ArmName, LeaseSettings> = {
  A: { leaseMs: 5_000, checkIntervalMs: 5_000 },
  B: { leaseMs: 5_000, checkIntervalMs: 5_000 },
  C: { leaseMs: 10_000, checkIntervalMs: 2_000 }
}

// Round trips, a worker's fetch and pg-boss's 0.5 s polling interval, on top of what the settings
// themselves allow.
export const PICKUP_ALLOWANCE_MS = 2_000

export const SHUTDOWN_HANDLER_MS = 2_000

const SHUTDOWN_STOP_AFTER_MS = 200

const WEB_ROOT = fileURLToPath(new URL("../../../../", import.meta.url))
const CRASH_WORKER = fileURLToPath(new URL("../crashWorker.ts", import.meta.url))

type CronExpression = {
  next(): { getTime(): number }
  prev(): { getTime(): number }
}

type ReferenceCronParser = {
  version: string
  parse(expression: string, options: { tz: string; currentDate: Date }): CronExpression
}

export type BootReading = {
  keys: string[]
  pendingJobs: number
}

// `reference` is each production pattern evaluated in UTC by `cron-parser` from `registeredAt`, the
// moment the last boot began registering.
export type ScheduleRegistrationResult = {
  boots: BootReading[]
  schedules: StoredSchedule[]
  reference: Record<string, number[]>
  referenceParserVersion: string
  registeredAt: number
}

// `occurrenceAt` is in epoch milliseconds, null when it could not be told. `recorded` when the back
// end stored it on the job; `derived` when it is the latest occurrence at or before the job's
// creation, which pg-boss's cron pass makes unambiguous: it sends an occurrence only within 60 s of
// it, and this pattern's occurrences are a minute apart.
export type ScheduledRun = {
  instance: number
  jobId: string
  occurrenceAt: number | null
  occurrenceSource: "recorded" | "derived" | null
  startedAt: number
}

export type LiveScheduleResult = {
  registeredAt: number
  expectedOccurrences: number[]
  runs: ScheduledRun[]
}

export type ChildExit = {
  code: number | null
  signal: NodeJS.Signals | null
}

export type CrashResult = {
  lease: LeaseSettings
  boundMs: number
  heldJobId: string
  childExit: ChildExit
  isChildAlive: boolean
  survivorRunJobIds: string[]
  killToRedeliveryMs: number
  counts: JobCounts
}

// Times are milliseconds from the handler's start.
export type ShutdownResult = {
  stopCalledAtMs: number
  handlerFinishedAtMs: number
  stopResolvedAtMs: number
  completedSignals: number
  failedAttempts: number
  countsAfterStop: JobCounts
  runs: number
}

type CrashWorkerEvent = { event: "ready" } | { event: "started"; jobId: string }

type CrashWorker = {
  child: ChildProcess
  events: CrashWorkerEvent[]
  exited: Promise<ChildExit>
  output: () => string
}

// As `registerRepeatableJobs` and `removeUnknownJobSchedulers` in `lib/jobs/schedules.ts`, through
// each arm's own calls: every schedule in code is upserted, then any the queue holds that the code
// no longer names is removed.
export async function registerSchedules(
  arm: QueueArm,
  queue: string,
  schedules: readonly ScheduleDefinition[]
): Promise<void> {
  for (const schedule of schedules) {
    await arm.upsertSchedule(queue, schedule)
  }

  const known = new Set(schedules.map((schedule) => schedule.key))
  const stored = await arm.listSchedules(queue, { from: new Date(), count: 1 })

  for (const schedule of stored) {
    if (!known.has(schedule.key)) await arm.removeSchedule(queue, schedule.key)
  }
}

// Three boots, each a fresh arm instance that registers and stops, as three worker starts would: the
// first with the retired schedule still in code, the next two without it. No instance works the
// queue, so a pending job is the next one a scheduler has queued.
export async function runScheduleRegistration(
  armName: ArmName
): Promise<ScheduleRegistrationResult> {
  const queue = "schedules"
  const parser = loadReferenceCronParser()
  const boots: BootReading[] = []

  await resetQueue(armName, queue)

  try {
    boots.push((await boot(armName, queue, [...PRODUCTION_SCHEDULES, RETIRED_SCHEDULE])).reading)
    boots.push((await boot(armName, queue, PRODUCTION_SCHEDULES)).reading)

    const registeredAt = Date.now()
    const last = await boot(armName, queue, PRODUCTION_SCHEDULES, new Date(registeredAt))

    boots.push(last.reading)

    return {
      boots,
      schedules: last.schedules,
      reference: Object.fromEntries(
        PRODUCTION_SCHEDULES.map(({ key, pattern }) => [
          key,
          referenceOccurrences(parser, pattern, registeredAt, OCCURRENCES_COMPARED)
        ])
      ),
      referenceParserVersion: parser.version,
      registeredAt
    }
  } finally {
    await resetQueue(armName, queue)
  }
}

// Two instances stand for two worker processes: each registers the schedule on boot, as every worker
// does, and both work the queue. The occurrences expected are the first ones after both have
// registered, and the run lasts until the last of them has left pg-boss's due window.
export async function runLiveSchedule(armName: ArmName): Promise<LiveScheduleResult> {
  const queue = "live-schedule"
  const parser = loadReferenceCronParser()
  const instances = [
    createArm(armName, { startsRelay: false }),
    createArm(armName, { startsRelay: false, clearsQueues: false })
  ]
  const runs: ScheduledRun[] = []

  try {
    for (const [index, instance] of instances.entries()) {
      await instance.start()
      await registerSchedules(instance, queue, [LIVE_SCHEDULE])
      await instance.work(
        queue,
        async (job) => {
          const startedAt = Date.now()

          runs.push({ instance: index, jobId: job.id, startedAt, ...toOccurrence(parser, job) })
        },
        { concurrency: 1 }
      )
    }

    const registeredAt = Date.now()
    const expectedOccurrences = referenceOccurrences(
      parser,
      LIVE_SCHEDULE.pattern,
      registeredAt,
      LIVE_OCCURRENCES
    )
    const lastOccurrence = expectedOccurrences.at(-1) ?? registeredAt

    await vi.waitFor(
      () => {
        if (!expectedOccurrences.every((occurrence) => hasRunFor(runs, occurrence))) {
          throw new Error(
            `The live schedule has not fired for every occurrence on arm ${armName}: expected ${JSON.stringify(expectedOccurrences)}, ran ${JSON.stringify(runs)}`
          )
        }
      },
      {
        timeout: lastOccurrence - Date.now() + DUE_WINDOW_MS,
        interval: WAIT_INTERVAL_MS
      }
    )
    await delay(Math.max(0, lastOccurrence + DUE_WINDOW_MS + DUPLICATE_GRACE_MS - Date.now()))

    return { registeredAt, expectedOccurrences, runs: [...runs] }
  } finally {
    for (const instance of instances.toReversed()) {
      await instance.stop()
    }
  }
}

// The worker that takes the job is a child process, so the kill is a real one: no `finally`, no
// close, no lock released. The parent instance owns the queue and the relay and starts working the
// queue only once the child holds the job, so the child is certain to take it. Both run with the
// declared lease, the child's to stop renewing it and the parent's to find it lapsed.
export async function runCrashRedelivery(armName: ArmName): Promise<CrashResult> {
  const queue = "crash"
  const lease = DECLARED_LEASES[armName]
  const survivor = createArm(armName, { lease })
  const survivorRunJobIds: string[] = []
  let crashWorker: CrashWorker | null = null
  let redeliveredAt = 0

  await survivor.start()

  try {
    await survivor.configureQueue(queue, {
      retry: { attempts: DEFAULT_ATTEMPTS, backoffMs: BACKOFF_BASE_MS[armName] },
      retention: PRODUCTION_RETENTION
    })
    // Opens the queue, which on arm A clears what an earlier run left, before the child works it.
    await survivor.countJobs(queue)

    const worker = spawnCrashWorker(armName, queue, lease)

    crashWorker = worker
    await waitForEvent(worker, (event) => event.event === "ready", "the crash worker to listen")
    await enqueueOne(survivor, queue, {})

    const held = await waitForEvent(
      worker,
      (event) => event.event === "started",
      "the crash worker to take the job"
    )
    const heldJobId = held.event === "started" ? held.jobId : ""

    await survivor.work(
      queue,
      async (job) => {
        if (survivorRunJobIds.length === 0) redeliveredAt = performance.now()

        survivorRunJobIds.push(job.id)
      },
      { concurrency: 1 }
    )

    const killedAt = performance.now()

    worker.child.kill("SIGKILL")

    const childExit = await worker.exited
    const isChildAlive = isProcessAlive(worker.child.pid)

    await vi.waitFor(
      () => {
        if (survivorRunJobIds.length === 0) {
          throw new Error(`The held job was not redelivered on arm ${armName}`)
        }
      },
      { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
    )

    const counts = await vi.waitFor(
      async () => {
        const read = await survivor.countJobs(queue)

        if (read.completed < 1) throw new Error(`The redelivered job has not completed`)

        return read
      },
      { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
    )

    return {
      lease,
      boundMs: redeliveryBoundMs(armName, lease),
      heldJobId,
      childExit,
      isChildAlive,
      survivorRunJobIds: [...survivorRunJobIds],
      killToRedeliveryMs: Math.round(redeliveredAt - killedAt),
      counts
    }
  } finally {
    if (crashWorker && crashWorker.child.exitCode === null && !crashWorker.child.signalCode) {
      crashWorker.child.kill("SIGKILL")
      await crashWorker.exited
    }

    await survivor.stop()
  }
}

// The upper bound on kill-to-redelivery each arm's settings allow, before the pickup allowance.
// BullMQ: the lock lapses at most `leaseMs` after the kill, and the stalled checker, which runs once
// a check interval across the queue, takes two passes: one marks the active job as a candidate, the
// next moves it back to waiting if its lock is gone by then. So lease plus two check intervals.
// pg-boss: the heartbeat lapses at most `leaseMs` after the kill, the next monitor step fails the
// attempt into a retry, and the retry waits its backoff, at most twice the base with pg-boss's
// jitter.
export function redeliveryBoundMs(armName: ArmName, lease: LeaseSettings): number {
  if (armName === "C") return lease.leaseMs + lease.checkIntervalMs + 2 * BACKOFF_BASE_MS.C

  return lease.leaseMs + 2 * lease.checkIntervalMs
}

// The worker instance stops while its handler is mid-job; a second instance that owns the queue
// reads it afterwards and then works it for a grace period, so a job given back rather than
// completed would run again.
export async function runGracefulShutdown(armName: ArmName): Promise<ShutdownResult> {
  const queue = "shutdown"
  const owner = createArm(armName)
  const worker = createArm(armName, { startsRelay: false, clearsQueues: false })
  let runs = 0
  let handlerStartedAt: number | null = null
  let handlerFinishedAt = 0
  let completedSignals = 0
  let failedAttempts = 0
  let isWorkerStopped = false

  await owner.start()
  await worker.start()

  try {
    // Opens the queue, which on arm A clears what an earlier run left, before the worker works it.
    await owner.countJobs(queue)
    await worker.work(
      queue,
      async () => {
        runs += 1
        handlerStartedAt = performance.now()
        await delay(SHUTDOWN_HANDLER_MS)
        handlerFinishedAt = performance.now()
      },
      {
        concurrency: 1,
        onCompleted: () => {
          completedSignals += 1
        },
        onFailedAttempt: () => {
          failedAttempts += 1
        }
      }
    )
    await enqueueOne(owner, queue, {})
    await vi.waitFor(
      () => {
        if (handlerStartedAt === null) throw new Error(`The job has not started on arm ${armName}`)
      },
      { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
    )
    await delay(SHUTDOWN_STOP_AFTER_MS)

    const startedAt = handlerStartedAt ?? 0
    const stopCalledAt = performance.now()

    await worker.stop()

    isWorkerStopped = true

    const stopResolvedAt = performance.now()
    const countsAfterStop = await owner.countJobs(queue)

    await owner.work(
      queue,
      async () => {
        runs += 1
      },
      { concurrency: 1 }
    )
    await delay(DUPLICATE_GRACE_MS)

    return {
      stopCalledAtMs: Math.round(stopCalledAt - startedAt),
      handlerFinishedAtMs: Math.round(handlerFinishedAt - startedAt),
      stopResolvedAtMs: Math.round(stopResolvedAt - startedAt),
      completedSignals,
      failedAttempts,
      countsAfterStop,
      runs
    }
  } finally {
    if (!isWorkerStopped) await worker.stop()

    await owner.stop()
  }
}

export function hasRunFor(runs: ScheduledRun[], occurrence: number): boolean {
  return runs.some((run) => run.occurrenceAt === occurrence)
}

// One instance that neither registers nor reads: on arm A its opening and closing the queue
// obliterates what an earlier run left in Redis, schedulers included. Arms B and C keep their
// queues in schemas the suite drops.
async function resetQueue(armName: ArmName, queue: string): Promise<void> {
  const arm = createArm(armName, { startsRelay: false })

  await arm.start()

  try {
    await arm.countJobs(queue)
  } finally {
    await arm.stop()
  }
}

// Neither runs the relay nor clears the queue, so what one boot registered is there for the next.
async function boot(
  armName: ArmName,
  queue: string,
  schedules: readonly ScheduleDefinition[],
  readFrom: Date = new Date()
): Promise<{ reading: BootReading; schedules: StoredSchedule[] }> {
  const arm = createArm(armName, { startsRelay: false, clearsQueues: false })

  await arm.start()

  try {
    await registerSchedules(arm, queue, schedules)

    const stored = await arm.listSchedules(queue, { from: readFrom, count: OCCURRENCES_COMPARED })
    const counts = await arm.countJobs(queue)

    return {
      reading: { keys: stored.map((schedule) => schedule.key), pendingJobs: counts.total },
      schedules: stored
    }
  } finally {
    await arm.stop()
  }
}

// `cron-parser` is not a dependency of this package, only of BullMQ and pg-boss, so it is loaded
// from where BullMQ resolves it rather than added as one.
function loadReferenceCronParser(): ReferenceCronParser {
  const requireFromHere = createRequire(import.meta.url)
  const requireFromBullmq = createRequire(requireFromHere.resolve("bullmq/package.json"))
  const parserModule: unknown = requireFromBullmq("cron-parser")
  const parserPackage: unknown = requireFromBullmq("cron-parser/package.json")

  if (!isCronParserModule(parserModule) || !isVersionedPackage(parserPackage)) {
    throw new Error("cron-parser did not load as expected")
  }

  const { CronExpressionParser } = parserModule

  return {
    version: parserPackage.version,
    parse: (expression, options) => CronExpressionParser.parse(expression, options)
  }
}

function toOccurrence(
  parser: ReferenceCronParser,
  job: SpikeJob
): Pick<ScheduledRun, "occurrenceAt" | "occurrenceSource"> {
  if (job.occurrenceAt !== undefined) {
    return { occurrenceAt: job.occurrenceAt, occurrenceSource: "recorded" }
  }

  if (job.createdAt === undefined) return { occurrenceAt: null, occurrenceSource: null }

  const expression = parser.parse(LIVE_SCHEDULE.pattern, {
    tz: "UTC",
    currentDate: new Date(job.createdAt + 1)
  })

  return { occurrenceAt: expression.prev().getTime(), occurrenceSource: "derived" }
}

function referenceOccurrences(
  parser: ReferenceCronParser,
  pattern: string,
  from: number,
  count: number
): number[] {
  const expression = parser.parse(pattern, { tz: "UTC", currentDate: new Date(from) })

  return Array.from({ length: count }, () => expression.next().getTime())
}

function isCronParserModule(
  value: unknown
): value is { CronExpressionParser: Pick<ReferenceCronParser, "parse"> } {
  if (typeof value !== "object" || value === null || !("CronExpressionParser" in value)) {
    return false
  }

  const parser = value.CronExpressionParser

  return typeof parser === "function" && "parse" in parser && typeof parser.parse === "function"
}

function isVersionedPackage(value: unknown): value is { version: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    typeof value.version === "string"
  )
}

// Node runs the child with tsx's loader in this process tree rather than through the `tsx` command,
// which would put a second process between the parent and the worker and leave the worker alive
// when the kill reaches only the first. tsx resolves the `@/` alias from `apps/web/tsconfig.json`.
function spawnCrashWorker(armName: ArmName, queue: string, lease: LeaseSettings): CrashWorker {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      CRASH_WORKER,
      armName,
      queue,
      String(lease.leaseMs),
      String(lease.checkIntervalMs)
    ],
    { cwd: WEB_ROOT, stdio: ["ignore", "pipe", "pipe"] }
  )
  const events: CrashWorkerEvent[] = []
  const output: string[] = []
  const exited = new Promise<ChildExit>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }))
  })

  if (!child.stdout || !child.stderr) throw new Error("The crash worker has no output to read")

  createInterface({ input: child.stdout }).on("line", (line) => {
    const event = toCrashWorkerEvent(line)

    if (event) events.push(event)
    else output.push(line)
  })
  child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()))

  return { child, events, exited, output: () => output.join("\n") }
}

async function waitForEvent(
  worker: CrashWorker,
  isWanted: (event: CrashWorkerEvent) => boolean,
  what: string
): Promise<CrashWorkerEvent> {
  return await vi.waitFor(
    () => {
      const event = worker.events.find(isWanted)

      if (event) return event

      if (worker.child.exitCode !== null) {
        throw new Error(`The crash worker exited before ${what}:\n${worker.output()}`)
      }

      throw new Error(`Timed out waiting for ${what}:\n${worker.output()}`)
    },
    { timeout: SETTLE_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
  )
}

function toCrashWorkerEvent(line: string): CrashWorkerEvent | null {
  let parsed: unknown

  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }

  if (typeof parsed !== "object" || parsed === null || !("event" in parsed)) return null

  if (parsed.event === "ready") return { event: "ready" }

  if (parsed.event === "started" && "jobId" in parsed && typeof parsed.jobId === "string") {
    return { event: "started", jobId: parsed.jobId }
  }

  return null
}

// Signal 0 tests for the process without touching it; EPERM means it exists but is not ours.
function isProcessAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false

  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

async function enqueueOne(arm: QueueArm, queue: string, data: JobData): Promise<void> {
  await database.transaction((transaction) => arm.enqueue(transaction, queue, data))
}
