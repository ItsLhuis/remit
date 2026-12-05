import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { connect } from "node:net"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

import { eq, sql } from "drizzle-orm"

import IORedis from "ioredis"

import { vi } from "vitest"

import { database } from "@/tests/integration/database"

import { createArm } from "../arms"
import { type ArmName, requireEnvironmentVariable } from "../queueArm"
import { REDIS_GUARD_LOG_VARIABLE, type RedisGuard, type RedisGuardTrip } from "../redisGuard"
import { rateLimitWindows } from "../spikeSchemas"
import { spawnSupportProcess, type SupportExit, type SupportProcess } from "../supportProcess"

const CRASH_WORKER = fileURLToPath(new URL("../crashWorker.ts", import.meta.url))
const RATE_LIMIT_WORKER = fileURLToPath(new URL("../rateLimitWorker.ts", import.meta.url))
const CONNECTION_WORKER = fileURLToPath(new URL("../connectionWorker.ts", import.meta.url))

// A sign-in limit's shape: 10 attempts a window, here a window of 5 s so a second one opens inside
// the test. 1,000 attempts from two processes take well under a second, so the first burst lands in
// one window, which the stored count confirms.
export const RATE_LIMIT = {
  processes: 2,
  max: 10,
  windowMs: 5_000,
  firstBurstPerProcess: 500,
  secondBurstPerProcess: 50
}

// `BETTER_AUTH_KEY_PREFIX` in `lib/rateLimit/betterAuthStorage.ts`, which is not exported: the
// stored count of an attempt through Better Auth is read under the key the adapter wrote.
const BETTER_AUTH_KEY_PREFIX = "auth:"

const CONNECTION_SAMPLES = 10
const CONNECTION_SAMPLE_INTERVAL_MS = 200
const WAIT_INTERVAL_MS = 50
const WINDOW_TIMEOUT_MS = 30_000

export type RefusalOutcome = { isRefused: true; message: string } | { isRefused: false }

export type GuardControlResult = {
  ioredisPaths: string[]
  constructedLikeArmA: RefusalOutcome
  constructedFromEachPath: RefusalOutcome[]
  socketToRedisPort: RefusalOutcome
  armAWorking: RefusalOutcome
  childArmA: { exit: SupportExit; events: number; trips: RedisGuardTrip[] }
  tripsInProcess: number
}

export type RateLimitThrough = "limiter" | "betterAuth"

export type LatencySummary = { p50: number; p95: number; p99: number; max: number }

// `storedCount` is the count the window row holds after the burst: every attempt counted in one
// window when it equals `attempts`.
export type BurstReading = {
  attempts: number
  admitted: number
  storedCount: number
  latencyMs: LatencySummary
}

export type RateLimitRun = {
  first: BurstReading
  second: BurstReading
  exits: SupportExit[]
}

// The most each kind of connection reached across the samples. `listening` counts those whose last
// statement was a LISTEN, which a connection held for notifications keeps showing.
export type ConnectionReading = {
  business: number
  businessListening: number
  queue: number
  queueListening: number
  queueStatements: string[]
}

export type WorkerConnections = {
  idle: ConnectionReading
  busy: ConnectionReading
  runningWhenBusy: number
  exit: SupportExit
}

// Each control must be refused: arm A's own client, every ioredis copy the guard patched, a raw
// socket to the test Redis, an arm A instance asked to work a queue, and an arm A crash worker run as
// a child with the guard's log set.
export async function runGuardControls(
  guard: RedisGuard,
  childTripLog: string
): Promise<GuardControlResult> {
  const redisUrl = requireEnvironmentVariable("REDIS_URL")
  const requireHere = createRequire(import.meta.url)
  const tripsBefore = guard.trips().length

  const constructedLikeArmA = outcomeOf(() => {
    new IORedis(redisUrl, { maxRetriesPerRequest: null, lazyConnect: true }).disconnect()
  })
  const constructedFromEachPath = guard.ioredisPaths.map((path) =>
    outcomeOf(() => {
      const loaded: unknown = requireHere(path)
      const Redis: unknown = loaded === null ? null : Reflect.get(Object(loaded), "Redis")

      if (typeof Redis !== "function") throw new Error(`${path} exports no Redis`)

      Reflect.construct(Redis, [redisUrl, { lazyConnect: true }])
    })
  )
  const socketToRedisPort = outcomeOf(() => {
    connect({ port: Number(new URL(redisUrl).port), host: "127.0.0.1" }).destroy()
  })
  const armAWorking = await armAOutcome()
  const childArmA = await crashWorkerOutcome(childTripLog)

  return {
    ioredisPaths: guard.ioredisPaths,
    constructedLikeArmA,
    constructedFromEachPath,
    socketToRedisPort,
    armAWorking,
    childArmA,
    tripsInProcess: guard.trips().length - tripsBefore
  }
}

export function readTripLog(path: string): RedisGuardTrip[] {
  if (!existsSync(path)) return []

  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const parsed: unknown = JSON.parse(line)

      if (!isRedisGuardTrip(parsed)) throw new Error(`Unreadable trip ${line}`)

      return { mechanism: parsed.mechanism, detail: parsed.detail }
    })
}

// Two processes, each with its own pool, send their bursts at once on one key: first enough to
// overrun the limit a hundredfold, then, once the database says the window has closed, a smaller
// burst into the next window.
export async function runRateLimitAcrossProcesses(
  through: RateLimitThrough,
  key: string
): Promise<RateLimitRun> {
  const storedKey = through === "betterAuth" ? `${BETTER_AUTH_KEY_PREFIX}${key}` : key
  const workers = Array.from({ length: RATE_LIMIT.processes }, () =>
    spawnSupportProcess(RATE_LIMIT_WORKER, [
      through,
      key,
      String(RATE_LIMIT.max),
      String(RATE_LIMIT.windowMs)
    ])
  )

  try {
    await Promise.all(workers.map((worker) => worker.waitForEvent("ready")))

    const first = await burst(workers, RATE_LIMIT.firstBurstPerProcess, storedKey)

    await waitUntilWindowCloses(storedKey)

    const second = await burst(workers, RATE_LIMIT.secondBurstPerProcess, storedKey)

    for (const worker of workers) worker.child.stdin?.end()

    return { first, second, exits: await Promise.all(workers.map((worker) => worker.exited)) }
  } finally {
    await stopAll(workers)
  }
}

// Counted from `pg_stat_activity` by application name: the worker's postgres.js business client
// (the transactions it enqueues in and, on arm B, the outbox relay with its LISTEN) under one name,
// and every connection the queue library opens under the other.
export async function measureWorkerConnections(armName: ArmName): Promise<WorkerConnections> {
  const names = {
    business: `queue-spike-${armName.toLowerCase()}-business`,
    queue: `queue-spike-${armName.toLowerCase()}-queue`
  }
  const worker = spawnSupportProcess(CONNECTION_WORKER, [armName, names.queue], {
    PGAPPNAME: names.business
  })

  try {
    await worker.waitForEvent("idle")

    const idle = await sampleConnections(names)

    worker.send("busy")

    const busyEvent = await worker.waitForEvent("busy")
    const busy = await sampleConnections(names)

    worker.child.stdin?.end()

    return {
      idle,
      busy,
      runningWhenBusy: Number(busyEvent.running),
      exit: await worker.exited
    }
  } finally {
    await stopAll([worker])
  }
}

export function summarizeLatencies(latenciesMs: number[]): LatencySummary {
  const sorted = latenciesMs.toSorted((left, right) => left - right)
  const at = (quantile: number): number =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)] ?? 0)

  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}

function outcomeOf(attempt: () => void): RefusalOutcome {
  try {
    attempt()

    return { isRefused: false }
  } catch (error) {
    return { isRefused: true, message: error instanceof Error ? error.message : String(error) }
  }
}

async function armAOutcome(): Promise<RefusalOutcome> {
  const arm = createArm("A", { startsRelay: false })

  await arm.start()

  try {
    await arm.work("redis-guard-control", async () => {}, { concurrency: 1 })

    return { isRefused: false }
  } catch (error) {
    return { isRefused: true, message: error instanceof Error ? error.message : String(error) }
  } finally {
    // Best-effort: a client refused only at the socket has no connection to quit, and its close
    // throws; the outcome above is what the control reports.
    await arm.stop().catch(() => {})
  }
}

async function crashWorkerOutcome(tripLog: string): Promise<GuardControlResult["childArmA"]> {
  const worker = spawnSupportProcess(CRASH_WORKER, ["A", "redis-guard-control", "5000", "5000"], {
    [REDIS_GUARD_LOG_VARIABLE]: tripLog
  })

  try {
    const exit = await worker.exited

    return { exit, events: worker.eventCount(), trips: readTripLog(tripLog) }
  } finally {
    await stopAll([worker])
  }
}

async function burst(
  workers: SupportProcess[],
  attemptsPerProcess: number,
  storedKey: string
): Promise<BurstReading> {
  const marks = workers.map((worker) => worker.eventCount())

  for (const worker of workers) worker.send(String(attemptsPerProcess))

  const results = await Promise.all(
    workers.map((worker, index) => worker.waitForEvent("burst", marks[index]))
  )
  const [window] = await database
    .select({ count: rateLimitWindows.count })
    .from(rateLimitWindows)
    .where(eq(rateLimitWindows.key, storedKey))

  return {
    attempts: results.reduce((sum, result) => sum + Number(result.attempts), 0),
    admitted: results.reduce((sum, result) => sum + Number(result.admitted), 0),
    storedCount: window?.count ?? 0,
    latencyMs: summarizeLatencies(results.flatMap((result) => toNumbers(result.latenciesMs)))
  }
}

// Asked of the database rather than of this host's clock, which the window's end was not set by.
async function waitUntilWindowCloses(storedKey: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const [window] = await database
        .select({ isOver: sql<boolean>`${rateLimitWindows.resetAt} <= clock_timestamp()` })
        .from(rateLimitWindows)
        .where(eq(rateLimitWindows.key, storedKey))

      if (!window?.isOver) throw new Error(`The window for ${storedKey} is still open`)
    },
    { timeout: WINDOW_TIMEOUT_MS, interval: WAIT_INTERVAL_MS }
  )
}

async function sampleConnections(names: {
  business: string
  queue: string
}): Promise<ConnectionReading> {
  const reading: ConnectionReading = {
    business: 0,
    businessListening: 0,
    queue: 0,
    queueListening: 0,
    queueStatements: []
  }
  const statements = new Set<string>()

  for (let sample = 0; sample < CONNECTION_SAMPLES; sample += 1) {
    const rows = await database.execute<{ application_name: string; statement: string }>(sql`
      SELECT application_name, left(regexp_replace(query, '[[:space:]]+', ' ', 'g'), 60) AS statement
      FROM pg_stat_activity
      WHERE application_name IN (${names.business}, ${names.queue})
    `)
    const count = (name: string, isListening: boolean) =>
      rows.filter(
        (row) => row.application_name === name && (!isListening || /^listen/i.test(row.statement))
      ).length

    reading.business = Math.max(reading.business, count(names.business, false))
    reading.businessListening = Math.max(reading.businessListening, count(names.business, true))
    reading.queue = Math.max(reading.queue, count(names.queue, false))
    reading.queueListening = Math.max(reading.queueListening, count(names.queue, true))

    for (const row of rows) {
      if (row.application_name === names.queue) statements.add(row.statement)
    }

    await delay(CONNECTION_SAMPLE_INTERVAL_MS)
  }

  return { ...reading, queueStatements: [...statements].toSorted() }
}

function isRedisGuardTrip(value: unknown): value is RedisGuardTrip {
  if (typeof value !== "object" || value === null) return false

  const mechanism: unknown = Reflect.get(value, "mechanism")
  const detail: unknown = Reflect.get(value, "detail")

  return (
    (mechanism === "construct" || mechanism === "clusterConnect" || mechanism === "socket") &&
    typeof detail === "string"
  )
}

function toNumbers(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === "number")
    : []
}

async function stopAll(workers: SupportProcess[]): Promise<void> {
  for (const worker of workers) {
    if (worker.child.exitCode === null && worker.child.signalCode === null) {
      worker.child.kill("SIGKILL")
      await worker.exited
    }
  }
}
