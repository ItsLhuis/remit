import { beforeAll, describe, expect, test } from "vitest"

import {
  type CrashResult,
  hasRunFor,
  LIVE_OCCURRENCES,
  type LiveScheduleResult,
  PICKUP_ALLOWANCE_MS,
  PRODUCTION_SCHEDULES,
  RETIRED_SCHEDULE,
  runCrashRedelivery,
  runLiveSchedule,
  runScheduleRegistration,
  type ScheduleRegistrationResult,
  SHUTDOWN_HANDLER_MS,
  type ShutdownResult
} from "../proofs/workerLifecycle"

export const SCENARIOS_TIMEOUT_MS = 420_000

// A schedule's job may start up to 60 s after its occurrence, which the nightly sweeps tolerate, and
// the lease that bounds redelivery after a crash may be at most 5 minutes.
const LIVE_FIRE_LIMIT_MS = 60_000
const LEASE_CEILING_MS = 300_000

export type ScheduleAndCrashResults = {
  registration: ScheduleRegistrationResult
  live: LiveScheduleResult
  crash: CrashResult
}

export async function runScheduleAndCrashScenarios(): Promise<ScheduleAndCrashResults> {
  const registration = await runScheduleRegistration()
  const crash = await runCrashRedelivery()
  const live = await runLiveSchedule()

  return { registration, live, crash }
}

// Proof 4's behaviour 10 on the result `resultOf` gives: a run started here or one already running
// elsewhere.
export function defineGracefulShutdownSuite(resultOf: () => Promise<ShutdownResult>): void {
  test(
    "stopping a worker waits for its in-flight job, which completes and never runs again",
    async () => {
      const shutdown = await resultOf()

      expect(shutdown.stopCalledAtMs).toBeLessThan(SHUTDOWN_HANDLER_MS)
      expect(shutdown.handlerFinishedAtMs).toBeGreaterThanOrEqual(SHUTDOWN_HANDLER_MS)
      expect(shutdown.stopResolvedAtMs).toBeGreaterThanOrEqual(shutdown.handlerFinishedAtMs)
      expect(shutdown.completedSignals).toBe(1)
      expect(shutdown.failedAttempts).toBe(0)
      expect(shutdown.countsAfterStop).toEqual({ completed: 1, total: 1 })
      expect(shutdown.runs).toBe(1)
    },
    SCENARIOS_TIMEOUT_MS
  )
}

// Proof 4's behaviours 6 to 9 on the results `resultsOf` gives: a run started here or one already
// running elsewhere.
export function defineScheduleAndCrashSuite(
  resultsOf: () => Promise<ScheduleAndCrashResults>
): void {
  describe("schedules and crash redelivery", () => {
    let results: ScheduleAndCrashResults | null = null

    beforeAll(async () => {
      results = await resultsOf()
    }, SCENARIOS_TIMEOUT_MS)

    function measured(): ScheduleAndCrashResults {
      if (!results) throw new Error("The scenarios did not run")

      return results
    }

    test("the six production schedules are stored as six-field patterns in UTC whose next occurrences match cron-parser", () => {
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
    })

    // pg-boss queues no job for a schedule until a cron pass sends a due occurrence, so a boot
    // leaves none pending.
    test("registering on every boot keeps one schedule per key and removes the one no longer in code", () => {
      const productionKeys = PRODUCTION_SCHEDULES.map((schedule) => schedule.key).toSorted()
      const readings = measured().registration.boots.map(({ keys, pendingJobs }) => ({
        keys: keys.toSorted(),
        pendingJobs
      }))

      expect(readings).toEqual([
        { keys: [...productionKeys, RETIRED_SCHEDULE.key].toSorted(), pendingJobs: 0 },
        { keys: productionKeys, pendingJobs: 0 },
        { keys: productionKeys, pendingJobs: 0 }
      ])
    })

    test("the live schedule ran for occurrences after it was registered", () => {
      const { registeredAt, expectedOccurrences, runs } = measured().live

      expect(expectedOccurrences).toHaveLength(LIVE_OCCURRENCES)
      expect(expectedOccurrences.every((occurrence) => occurrence > registeredAt)).toBe(true)
      expect(runs.length).toBeGreaterThanOrEqual(LIVE_OCCURRENCES)
    })

    test(`a schedule's job starts within ${LIVE_FIRE_LIMIT_MS / 1_000} s of its occurrence`, () => {
      const { expectedOccurrences, runs } = measured().live

      for (const occurrence of expectedOccurrences) {
        const starts = runs
          .filter((run) => run.occurrenceAt === occurrence)
          .map((run) => run.startedAt - occurrence)

        expect(starts.length, new Date(occurrence).toISOString()).toBeGreaterThan(0)
        expect(Math.min(...starts)).toBeGreaterThanOrEqual(0)
        expect(Math.min(...starts)).toBeLessThanOrEqual(LIVE_FIRE_LIMIT_MS)
      }
    })

    test("two worker instances that both register and work the schedule run each occurrence once", () => {
      const { expectedOccurrences, runs } = measured().live

      expect(runs.filter((run) => run.occurrenceAt === null)).toEqual([])

      for (const occurrence of expectedOccurrences) {
        expect(hasRunFor(runs, occurrence)).toBe(true)
        expect(
          runs.filter((run) => run.occurrenceAt === occurrence),
          new Date(occurrence).toISOString()
        ).toHaveLength(1)
      }
    })

    test("the crash worker held the job and was killed with SIGKILL", () => {
      const { heldJobId, childExit, isChildAlive, lease } = measured().crash

      expect(heldJobId).not.toBe("")
      expect(childExit).toEqual({ code: null, signal: "SIGKILL" })
      expect(isChildAlive).toBe(false)
      expect(lease.leaseMs).toBeLessThanOrEqual(LEASE_CEILING_MS)
    })

    test("a job held by a worker killed with SIGKILL is redelivered to the other instance within the declared lease", () => {
      const { heldJobId, survivorRunJobIds, killToRedeliveryMs, boundMs, counts } = measured().crash

      expect(survivorRunJobIds).toEqual([heldJobId])
      expect(killToRedeliveryMs).toBeLessThanOrEqual(boundMs + PICKUP_ALLOWANCE_MS)
      expect(counts).toEqual({ completed: 1, total: 1 })
    })
  })
}
