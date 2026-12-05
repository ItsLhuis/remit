import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { selectArms } from "./support/arms"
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
  type HeldOpenTransactionResult,
  type PlainQueueAddRollbackResult,
  type RelayCrashPoint,
  type RelayCrashResult
} from "./support/proofs/transactionalEnqueue"
import { type ArmName } from "./support/queueArm"
import { installRedisGuard, REDIS_GUARD_LOG_VARIABLE } from "./support/redisGuard"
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
  RELAY_CRASH_POINTS,
  TRANSACTIONAL_ENQUEUE_SCENARIOS
} from "./support/suites/transactionalEnqueue"
import {
  defineWorkerBehavioursSuite,
  WORKER_BEHAVIOUR_SCENARIOS,
  type WorkerBehaviourResults
} from "./support/suites/workerBehaviours"
import {
  defineWorkerLifecycleSuite,
  runWorkerLifecycleScenarios,
  SCENARIOS_TIMEOUT_MS,
  type WorkerLifecycleResults
} from "./support/suites/workerLifecycle"

const CONTROL_TIMEOUT_MS = 60_000
const RATE_LIMIT_TIMEOUT_MS = 90_000
const CONNECTIONS_TIMEOUT_MS = 120_000

// Arm A is BullMQ on Redis, the arm this file shows refused.
const REDIS_FREE_ARMS = selectArms().filter((arm) => arm !== "A")

// `QUEUE_SPIKE_ARMS=A` selects no arm to rerun, and Vitest fails a suite that holds no test.
const hasRedisFreeArms = REDIS_FREE_ARMS.length > 0

const RATE_LIMIT_KEYS: Record<RateLimitThrough, string> = {
  limiter: "redis-free-limiter",
  betterAuth: "203.0.113.7|/sign-in/email"
}

type ArmReruns = {
  commitOrRollback: Promise<CommitOrRollbackResult>
  heldOpenTransaction: Promise<HeldOpenTransactionResult>
  duplicateKey: Promise<DuplicateKeyResult>
  relayCrash: Map<RelayCrashPoint, Promise<RelayCrashResult>>
  plainQueueAddRollback: Promise<PlainQueueAddRollbackResult> | null
  groupFairness: Promise<GroupFairnessResult>
  workerBehaviours: Promise<WorkerBehaviourResults>
  unservedQueue: Promise<UnservedQueueProbe> | null
  workerLifecycle: Promise<WorkerLifecycleResults>
  connections: Promise<WorkerConnections>
}

// Installed as the file loads, before any arm exists: nothing in this process may construct a Redis
// client or open a socket to a Redis port from here on.
const guard = installRedisGuard()
const tripLogDirectory = mkdtempSync(join(tmpdir(), "queue-spike-redis-guard-"))
const controlTripLog = join(tripLogDirectory, "control.jsonl")
const rerunTripLog = join(tripLogDirectory, "reruns.jsonl")
const reruns = new Map<ArmName, ArmReruns>()
const rateLimitRuns = new Map<RateLimitThrough, Promise<RateLimitRun>>()

let controls: GuardControlResult | null = null
let tripsAfterControls = 0
let publicTablesBefore: string[] = []

// The controls run first and alone, so every trip after them belongs to a rerun. Then each arm's
// scenarios run in turn, as each proof file runs them, with the two arms and the rate-limit runs at
// once: the arms keep their queues in separate schemas and their outbox rows apart. A run's
// rejection surfaces in the test that awaits it.
beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()

  controls = await runGuardControls(guard, controlTripLog)
  tripsAfterControls = guard.trips().length
  process.env[REDIS_GUARD_LOG_VARIABLE] = rerunTripLog

  for (const armName of REDIS_FREE_ARMS) reruns.set(armName, scheduleReruns(armName))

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

  test("refuses a Redis client constructed as arm A constructs one, from every ioredis copy", () => {
    const { constructedLikeArmA, constructedFromEachPath, ioredisPaths } = controlled()

    expect(ioredisPaths.length).toBeGreaterThan(0)
    expect(constructedLikeArmA).toEqual({ isRefused: true, message: expect.any(String) })
    expect(constructedFromEachPath).toEqual(
      ioredisPaths.map(() => ({ isRefused: true, message: expect.any(String) }))
    )
  })

  test("refuses a socket to the Redis port", () => {
    expect(controlled().socketToRedisPort).toEqual({
      isRefused: true,
      message: expect.stringContaining("socket")
    })
  })

  test("refuses an arm A instance working a queue, in this process and in a worker process", () => {
    const { armAWorking, childArmA, tripsInProcess } = controlled()

    expect(armAWorking).toEqual({ isRefused: true, message: expect.stringContaining("construct") })
    expect(tripsInProcess).toBeGreaterThanOrEqual(4)
    expect(childArmA.events).toBe(0)
    expect(childArmA.exit.code).not.toBe(0)
    expect(childArmA.trips).toContainEqual(expect.objectContaining({ mechanism: "construct" }))
  })
})

describe.runIf(hasRedisFreeArms)("proof 1 without Redis", () => {
  defineTransactionalEnqueueSuite(REDIS_FREE_ARMS, {
    commitOrRollback: (armName) => rerunsOf(armName).commitOrRollback,
    heldOpenTransaction: (armName) => rerunsOf(armName).heldOpenTransaction,
    duplicateKey: (armName) => rerunsOf(armName).duplicateKey,
    relayCrash: (armName, crashPoint) =>
      scheduled(rerunsOf(armName).relayCrash.get(crashPoint), `relay crash on ${armName}`),
    plainQueueAddRollback: (armName) =>
      scheduled(rerunsOf(armName).plainQueueAddRollback, `C11-2 on ${armName}`)
  })
})

describe.runIf(hasRedisFreeArms)("proof 3 without Redis", () => {
  defineGroupFairnessSuite(REDIS_FREE_ARMS, (armName) => rerunsOf(armName).groupFairness)
})

describe.runIf(hasRedisFreeArms)("proof 4 without Redis", () => {
  defineWorkerBehavioursSuite(REDIS_FREE_ARMS, {
    resultsOf: (armName) => rerunsOf(armName).workerBehaviours,
    unservedQueue: () => scheduled(rerunsOf("C").unservedQueue, "the unserved queue on C")
  })
  defineWorkerLifecycleSuite(REDIS_FREE_ARMS, (armName) => rerunsOf(armName).workerLifecycle)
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

describe.runIf(hasRedisFreeArms)("Postgres connections per worker", () => {
  test.each(REDIS_FREE_ARMS)(
    "records the connections an idle and a busy worker hold on arm %s",
    async (armName) => {
      const connections = await rerunsOf(armName).connections

      console.info(JSON.stringify({ connections: armName, ...connections }))

      expect(connections.runningWhenBusy).toBe(6)
      expect(connections.idle.queue).toBeGreaterThan(0)
      expect(connections.exit).toEqual({ code: 0, signal: null })
    },
    CONNECTIONS_TIMEOUT_MS
  )
})

describe("nothing constructs a Redis client", () => {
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
})

// The same scenarios, with the same sizes, as the proof files run, in the order they run them.
function scheduleReruns(armName: ArmName): ArmReruns {
  const lane = createLane()
  const scenarios = TRANSACTIONAL_ENQUEUE_SCENARIOS
  const commitOrRollback = lane(() => scenarios.commitOrRollback(armName))
  const heldOpenTransaction = lane(() => scenarios.heldOpenTransaction(armName))
  const duplicateKey = lane(() => scenarios.duplicateKey(armName))
  const relayCrash = new Map<RelayCrashPoint, Promise<RelayCrashResult>>()
  let plainQueueAddRollback: Promise<PlainQueueAddRollbackResult> | null = null

  if (armName !== "C") {
    for (const crashPoint of RELAY_CRASH_POINTS) {
      relayCrash.set(
        crashPoint,
        lane(() => scenarios.relayCrash(armName, crashPoint))
      )
    }

    plainQueueAddRollback = lane(() => scenarios.plainQueueAddRollback(armName))
  }

  const groupFairness = lane(() => runIntegrationSizeGroupFairness(armName))
  const workerBehaviours = lane(() => WORKER_BEHAVIOUR_SCENARIOS.resultsOf(armName))
  const unservedQueue =
    armName === "C" ? lane(() => WORKER_BEHAVIOUR_SCENARIOS.unservedQueue()) : null
  const workerLifecycle = lane(() => runWorkerLifecycleScenarios(armName))
  const connections = lane(() => measureWorkerConnections(armName))

  return {
    commitOrRollback,
    heldOpenTransaction,
    duplicateKey,
    relayCrash,
    plainQueueAddRollback,
    groupFairness,
    workerBehaviours,
    unservedQueue,
    workerLifecycle,
    connections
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

function rerunsOf(armName: ArmName): ArmReruns {
  const armReruns = reruns.get(armName)

  if (!armReruns) throw new Error(`Arm ${armName} was not rerun`)

  return armReruns
}

function scheduled<T>(run: Promise<T> | null | undefined, what: string): Promise<T> {
  if (!run) throw new Error(`${what} was not scheduled`)

  return run
}

function everyRun(): Promise<unknown>[] {
  return [
    ...rateLimitRuns.values(),
    ...[...reruns.values()].flatMap((armReruns) => [
      armReruns.commitOrRollback,
      armReruns.heldOpenTransaction,
      armReruns.duplicateKey,
      ...armReruns.relayCrash.values(),
      armReruns.plainQueueAddRollback ?? Promise.resolve(),
      armReruns.groupFairness,
      armReruns.workerBehaviours,
      armReruns.unservedQueue ?? Promise.resolve(),
      armReruns.workerLifecycle,
      armReruns.connections
    ])
  ]
}
