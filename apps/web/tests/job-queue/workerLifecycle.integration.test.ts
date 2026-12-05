import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { selectArms } from "./support/arms"
import {
  type CrashResult,
  hasRunFor,
  LIVE_OCCURRENCES,
  type LiveScheduleResult,
  PICKUP_ALLOWANCE_MS,
  PRODUCTION_SCHEDULES,
  RETIRED_SCHEDULE,
  runCrashRedelivery,
  runGracefulShutdown,
  runLiveSchedule,
  runScheduleRegistration,
  type ScheduleRegistrationResult,
  SHUTDOWN_HANDLER_MS,
  type ShutdownResult
} from "./support/proofs/workerLifecycle"
import { type ArmName } from "./support/queueArm"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"

const SCENARIOS_TIMEOUT_MS = 420_000

// A schedule's job may start up to 60 s after its occurrence, which the nightly sweeps tolerate, and
// the lease that bounds redelivery after a crash may be at most 5 minutes.
const LIVE_FIRE_LIMIT_MS = 60_000
const LEASE_CEILING_MS = 300_000

// What each back end keeps queued for a schedule nobody works, recorded by running it: BullMQ queues
// the next occurrence's job when the scheduler is written, pg-boss sends one only from a cron pass
// once the occurrence is due.
const PENDING_JOBS_PER_SCHEDULE: Record<ArmName, number> = { A: 1, B: 1, C: 0 }

type Behaviour =
  | "patterns"
  | "idempotentRegistration"
  | "liveFire"
  | "onePerOccurrence"
  | "crashRedelivery"
  | "gracefulShutdown"

// The measured gaps, kept as a hand-written list rather than derived: an arm whose behaviour starts
// passing makes its `test.fails` fail, which is the signal to move it off this list.
const KNOWN_GAPS: Record<ArmName, Partial<Record<Behaviour, string>>> = {
  A: {},
  B: {},
  C: {}
}

type ScenarioResults = {
  registration: ScheduleRegistrationResult
  live: LiveScheduleResult
  crash: CrashResult
  shutdown: ShutdownResult
}

const scenarioRuns = new Map<ArmName, Promise<ScenarioResults>>()

let publicTablesBefore: string[] = []

// The arms run at once, each its scenarios in turn, since the live schedule waits out real minutes;
// arms never share a queue or a relay. A run's rejection is handled here and surfaced by
// the arm's own `beforeAll`, so one failing arm neither hides nor aborts the others.
beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()

  for (const armName of selectArms()) {
    const run = runScenarios(armName)

    run.catch(() => {})
    scenarioRuns.set(armName, run)
  }
})

afterAll(async () => {
  await Promise.allSettled(scenarioRuns.values())
  await dropSpikeSchemas()

  expect(await listSpikeSchemas()).toEqual([])
  expect(await listPublicTables()).toEqual(publicTablesBefore)
}, SCENARIOS_TIMEOUT_MS)

describe.each(selectArms())("worker lifecycle on arm %s", (armName) => {
  let results: ScenarioResults | null = null

  beforeAll(async () => {
    results = (await scenarioRuns.get(armName)) ?? null
  }, SCENARIOS_TIMEOUT_MS)

  function measured(): ScenarioResults {
    if (!results) throw new Error(`The scenarios did not run on arm ${armName}`)

    return results
  }

  behaviourTest(
    armName,
    "patterns",
    "the six production schedules are stored as six-field patterns in UTC whose next occurrences match cron-parser",
    () => {
      const { schedules, reference } = measured().registration
      const stored = Object.fromEntries(schedules.map((schedule) => [schedule.key, schedule]))

      for (const { key, pattern } of PRODUCTION_SCHEDULES) {
        expect(stored[key], key).toEqual({
          key,
          pattern,
          timezone: "UTC",
          occurrencesMs: reference[key]
        })
      }
    }
  )

  behaviourTest(
    armName,
    "idempotentRegistration",
    "registering on every boot keeps one schedule per key and removes the one no longer in code",
    () => {
      const productionKeys = PRODUCTION_SCHEDULES.map((schedule) => schedule.key).toSorted()
      const perSchedule = PENDING_JOBS_PER_SCHEDULE[armName]
      const readings = measured().registration.boots.map(({ keys, pendingJobs }) => ({
        keys: keys.toSorted(),
        pendingJobs
      }))

      expect(readings).toEqual([
        {
          keys: [...productionKeys, RETIRED_SCHEDULE.key].toSorted(),
          pendingJobs: (productionKeys.length + 1) * perSchedule
        },
        { keys: productionKeys, pendingJobs: productionKeys.length * perSchedule },
        { keys: productionKeys, pendingJobs: productionKeys.length * perSchedule }
      ])
    }
  )

  // A `test.fails` passes on any failure, so the live run's own soundness is asserted here, where a
  // broken run cannot pass for a missing behaviour.
  test(`the live schedule ran for occurrences after it was registered on arm ${armName}`, () => {
    const { registeredAt, expectedOccurrences, runs } = measured().live

    expect(expectedOccurrences).toHaveLength(LIVE_OCCURRENCES)
    expect(expectedOccurrences.every((occurrence) => occurrence > registeredAt)).toBe(true)
    expect(runs.length).toBeGreaterThanOrEqual(LIVE_OCCURRENCES)
  })

  behaviourTest(
    armName,
    "liveFire",
    `a schedule's job starts within ${LIVE_FIRE_LIMIT_MS / 1_000} s of its occurrence`,
    () => {
      const { expectedOccurrences, runs } = measured().live

      for (const occurrence of expectedOccurrences) {
        const starts = runs
          .filter((run) => run.occurrenceAt === occurrence)
          .map((run) => run.startedAt - occurrence)

        expect(starts.length, new Date(occurrence).toISOString()).toBeGreaterThan(0)
        expect(Math.min(...starts)).toBeGreaterThanOrEqual(0)
        expect(Math.min(...starts)).toBeLessThanOrEqual(LIVE_FIRE_LIMIT_MS)
      }
    }
  )

  behaviourTest(
    armName,
    "onePerOccurrence",
    "two worker instances that both register and work the schedule run each occurrence once",
    () => {
      const { expectedOccurrences, runs } = measured().live

      expect(runs.filter((run) => run.occurrenceAt === null)).toEqual([])

      for (const occurrence of expectedOccurrences) {
        expect(hasRunFor(runs, occurrence)).toBe(true)
        expect(
          runs.filter((run) => run.occurrenceAt === occurrence),
          new Date(occurrence).toISOString()
        ).toHaveLength(1)
      }
    }
  )

  test(`the crash worker held the job and was killed with SIGKILL on arm ${armName}`, () => {
    const { heldJobId, childExit, isChildAlive, lease } = measured().crash

    expect(heldJobId).not.toBe("")
    expect(childExit).toEqual({ code: null, signal: "SIGKILL" })
    expect(isChildAlive).toBe(false)
    expect(lease.leaseMs).toBeLessThanOrEqual(LEASE_CEILING_MS)
  })

  behaviourTest(
    armName,
    "crashRedelivery",
    "a job held by a worker killed with SIGKILL is redelivered to the other instance within the declared lease",
    () => {
      const { heldJobId, survivorRunJobIds, killToRedeliveryMs, boundMs, counts } = measured().crash

      expect(survivorRunJobIds).toEqual([heldJobId])
      expect(killToRedeliveryMs).toBeLessThanOrEqual(boundMs + PICKUP_ALLOWANCE_MS)
      expect(counts).toEqual({ completed: 1, total: 1 })
    }
  )

  behaviourTest(
    armName,
    "gracefulShutdown",
    "stopping a worker waits for its in-flight job, which completes and never runs again",
    () => {
      const shutdown = measured().shutdown

      expect(shutdown.stopCalledAtMs).toBeLessThan(SHUTDOWN_HANDLER_MS)
      expect(shutdown.handlerFinishedAtMs).toBeGreaterThanOrEqual(SHUTDOWN_HANDLER_MS)
      expect(shutdown.stopResolvedAtMs).toBeGreaterThanOrEqual(shutdown.handlerFinishedAtMs)
      expect(shutdown.completedSignals).toBe(1)
      expect(shutdown.failedAttempts).toBe(0)
      expect(shutdown.countsAfterStop).toEqual({ completed: 1, total: 1 })
      expect(shutdown.runs).toBe(1)
    }
  )
})

// One scenario at a time within an arm: on arms A and B an instance that runs the outbox relay
// publishes every row of its arm, through queues configured for its own scenario.
async function runScenarios(armName: ArmName): Promise<ScenarioResults> {
  const registration = await runScheduleRegistration(armName)
  const crash = await runCrashRedelivery(armName)
  const shutdown = await runGracefulShutdown(armName)
  const live = await runLiveSchedule(armName)

  return { registration, live, crash, shutdown }
}

function behaviourTest(
  armName: ArmName,
  behaviour: Behaviour,
  name: string,
  assertBehaviour: () => void
): void {
  const gap = KNOWN_GAPS[armName][behaviour]

  if (gap) {
    test.fails(`${gap}: ${name} on arm ${armName}`, assertBehaviour)
  } else {
    test(`${name} on arm ${armName}`, assertBehaviour)
  }
}
