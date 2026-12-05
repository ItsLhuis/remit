import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { type UnservedQueueProbe } from "./support/pgBossArm"
import { type GroupFairnessResult } from "./support/proofs/groupFairness"
import {
  type GuardControlResult,
  measureWorkerConnections,
  RATE_LIMIT,
  type RateLimitRun,
  type RateLimitThrough,
  readTripLog,
  runGuardControls,
  runRateLimitAcrossProcesses,
  type WorkerConnections
} from "./support/proofs/redisFree"
import {
  type CommitOrRollbackResult,
  type DuplicateKeyResult,
  type HeldOpenTransactionResult
} from "./support/proofs/transactionalEnqueue"
import { runGracefulShutdown, type ShutdownResult } from "./support/proofs/workerLifecycle"
import { installRedisGuard, REDIS_GUARD_LOG_VARIABLE, REDIS_PORTS } from "./support/redisGuard"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"
import {
  defineGroupFairnessSuite,
  runIntegrationSizeGroupFairness
} from "./support/suites/groupFairness"
import {
  defineTransactionalEnqueueSuite,
  TRANSACTIONAL_ENQUEUE_SCENARIOS
} from "./support/suites/transactionalEnqueue"
import {
  defineWorkerBehavioursSuite,
  WORKER_BEHAVIOUR_SCENARIOS,
  type WorkerBehaviourResults
} from "./support/suites/workerBehaviours"
import {
  defineGracefulShutdownSuite,
  defineScheduleAndCrashSuite,
  runScheduleAndCrashScenarios,
  type ScheduleAndCrashResults,
  SCENARIOS_TIMEOUT_MS
} from "./support/suites/workerLifecycle"

const CONTROL_TIMEOUT_MS = 60_000
const RATE_LIMIT_TIMEOUT_MS = 90_000
const CONNECTIONS_TIMEOUT_MS = 120_000

const RATE_LIMIT_KEYS: Record<RateLimitThrough, string> = {
  limiter: "redis-free-limiter",
  betterAuth: "203.0.113.7|/sign-in/email"
}

type Reruns = {
  commitOrRollback: Promise<CommitOrRollbackResult>
  heldOpenTransaction: Promise<HeldOpenTransactionResult>
  duplicateKey: Promise<DuplicateKeyResult>
  groupFairness: Promise<GroupFairnessResult>
  workerBehaviours: Promise<WorkerBehaviourResults>
  unservedQueue: Promise<UnservedQueueProbe>
  scheduleAndCrash: Promise<ScheduleAndCrashResults>
  gracefulShutdown: Promise<ShutdownResult>
  connections: Promise<WorkerConnections>
}

// Installed as the file loads, before any pg-boss instance exists: nothing in this process may
// construct a Redis client or open a socket to a Redis port from here on.
const guard = installRedisGuard()
const tripLogDirectory = mkdtempSync(join(tmpdir(), "job-queue-redis-guard-"))
const controlTripLog = join(tripLogDirectory, "control.jsonl")
const rerunTripLog = join(tripLogDirectory, "reruns.jsonl")
const rateLimitRuns = new Map<RateLimitThrough, Promise<RateLimitRun>>()

let reruns: Reruns | null = null
let controls: GuardControlResult | null = null
let tripsAfterControls = 0
let publicTablesBefore: string[] = []

// The controls run first and alone, so every trip after them belongs to a rerun. Then the
// scenarios run in turn, as the proof files run them, with the rate-limit runs beside them. A run's
// rejection surfaces in the test that awaits it.
beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()

  controls = await runGuardControls(guard, controlTripLog)
  tripsAfterControls = guard.trips().length
  process.env[REDIS_GUARD_LOG_VARIABLE] = rerunTripLog

  reruns = scheduleReruns()

  const rateLimitLane = createLane()

  for (const through of ["limiter", "betterAuth"] as const) {
    rateLimitRuns.set(
      through,
      rateLimitLane(() => runRateLimitAcrossProcesses(through, RATE_LIMIT_KEYS[through]))
    )
  }
}, CONTROL_TIMEOUT_MS)

afterAll(async () => {
  await Promise.allSettled(everyRun())
  await dropSpikeSchemas()

  delete process.env[REDIS_GUARD_LOG_VARIABLE]
  guard.uninstall()
  rmSync(tripLogDirectory, { recursive: true, force: true })

  expect(await listSpikeSchemas()).toEqual([])
  expect(await listPublicTables()).toEqual(publicTablesBefore)
}, SCENARIOS_TIMEOUT_MS)

describe("the Redis guard", () => {
  function controlled(): GuardControlResult {
    if (!controls) throw new Error("The guard controls did not run")

    return controls
  }

  test("refuses a Redis client constructed from the ioredis package", () => {
    expect(controlled().constructedClient).toEqual({
      isRefused: true,
      message: expect.stringContaining("construct")
    })
  })

  test("refuses a socket to each Redis port", () => {
    expect(controlled().socketsToRedisPorts).toEqual(
      REDIS_PORTS.map(() => ({ isRefused: true, message: expect.stringContaining("socket") }))
    )
  })

  test("counts every refusal in this process and refuses a Redis client in a worker process", () => {
    const { tripsInProcess, childClient } = controlled()

    expect(tripsInProcess).toBe(1 + REDIS_PORTS.length)
    expect(childClient.events).toBe(0)
    expect(childClient.exit.code).not.toBe(0)
    expect(childClient.trips).toContainEqual(expect.objectContaining({ mechanism: "construct" }))
  })
})

describe("proof 1 without Redis", () => {
  defineTransactionalEnqueueSuite({
    commitOrRollback: () => rerunsOf().commitOrRollback,
    heldOpenTransaction: () => rerunsOf().heldOpenTransaction,
    duplicateKey: () => rerunsOf().duplicateKey
  })
})

describe("proof 3 without Redis", () => {
  defineGroupFairnessSuite(() => rerunsOf().groupFairness)
})

describe("proof 4 without Redis", () => {
  defineWorkerBehavioursSuite({
    results: () => rerunsOf().workerBehaviours,
    unservedQueue: () => rerunsOf().unservedQueue
  })
  defineScheduleAndCrashSuite(() => rerunsOf().scheduleAndCrash)
  defineGracefulShutdownSuite(() => rerunsOf().gracefulShutdown)
})

describe("rate limits across processes without Redis", () => {
  const total = RATE_LIMIT.processes * RATE_LIMIT.firstBurstPerProcess
  const secondTotal = RATE_LIMIT.processes * RATE_LIMIT.secondBurstPerProcess

  test.each(["limiter", "betterAuth"] as const)(
    `exactly ${RATE_LIMIT.max} of ${total} attempts sent at once from two processes are admitted in one window, and ${RATE_LIMIT.max} again in the next, through %s`,
    async (through) => {
      const run = await scheduled(rateLimitRuns.get(through), `the ${through} run`)

      console.info(JSON.stringify({ rateLimit: through, ...run }))

      expect(run.first).toMatchObject({ attempts: total, admitted: RATE_LIMIT.max })
      expect(run.first.storedCount).toBe(total)
      expect(run.second).toMatchObject({ attempts: secondTotal, admitted: RATE_LIMIT.max })
      expect(run.second.storedCount).toBe(secondTotal)
      expect(run.exits).toEqual(run.exits.map(() => ({ code: 0, signal: null })))
    },
    RATE_LIMIT_TIMEOUT_MS
  )
})

test(
  "records the Postgres connections an idle and a busy worker hold",
  async () => {
    const connections = await rerunsOf().connections

    console.info(JSON.stringify({ connections }))

    expect(connections.runningWhenBusy).toBe(6)
    expect(connections.idle.queue).toBeGreaterThan(0)
    expect(connections.exit).toEqual({ code: 0, signal: null })
  },
  CONNECTIONS_TIMEOUT_MS
)

test(
  "no Redis client was constructed or connected by the reruns, here or in a worker process",
  async () => {
    await Promise.allSettled(everyRun())

    expect({
      inThisProcess: guard.trips().slice(tripsAfterControls),
      inWorkerProcesses: readTripLog(rerunTripLog)
    }).toEqual({ inThisProcess: [], inWorkerProcesses: [] })
  },
  SCENARIOS_TIMEOUT_MS
)

// The same scenarios, with the same sizes, as the proof files run, in the order they run them.
function scheduleReruns(): Reruns {
  const lane = createLane()
  const scenarios = TRANSACTIONAL_ENQUEUE_SCENARIOS

  return {
    commitOrRollback: lane(scenarios.commitOrRollback),
    heldOpenTransaction: lane(scenarios.heldOpenTransaction),
    duplicateKey: lane(scenarios.duplicateKey),
    groupFairness: lane(runIntegrationSizeGroupFairness),
    workerBehaviours: lane(WORKER_BEHAVIOUR_SCENARIOS.results),
    unservedQueue: lane(WORKER_BEHAVIOUR_SCENARIOS.unservedQueue),
    scheduleAndCrash: lane(runScheduleAndCrashScenarios),
    gracefulShutdown: lane(runGracefulShutdown),
    connections: lane(measureWorkerConnections)
  }
}

// Runs its tasks one at a time, in the order given, each after the one before has settled either
// way; a task's own promise still rejects for whoever awaits it.
function createLane(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()

  return (task) => {
    const run = tail.then(task)

    tail = run.catch(() => {})

    return run
  }
}

function rerunsOf(): Reruns {
  if (!reruns) throw new Error("The reruns were not scheduled")

  return reruns
}

function scheduled<T>(run: Promise<T> | undefined, what: string): Promise<T> {
  if (!run) throw new Error(`${what} was not scheduled`)

  return run
}

function everyRun(): Promise<unknown>[] {
  return [...rateLimitRuns.values(), ...(reruns ? Object.values(reruns) : [])]
}
