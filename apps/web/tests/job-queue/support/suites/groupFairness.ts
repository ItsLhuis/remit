import { beforeAll, describe, expect, test } from "vitest"

import {
  GROUP_CONCURRENCY,
  type GroupFairnessOptions,
  type GroupFairnessResult,
  runGroupFairness
} from "../proofs/groupFairness"

const SCENARIO_TIMEOUT_MS = 240_000

export const INTEGRATION_SIZE: GroupFairnessOptions = {
  entityOneJobs: 200,
  entityTwoJobs: 20,
  handlerMs: 50,
  interactiveIntervalMs: 200
}

export function runIntegrationSizeGroupFairness(): Promise<GroupFairnessResult> {
  return runGroupFairness(INTEGRATION_SIZE)
}

// Proof 3's tests on the result `resultOf` gives: a run started here or one already running
// elsewhere.
export function defineGroupFairnessSuite(resultOf: () => Promise<GroupFairnessResult>): void {
  describe("group concurrency and fairness", () => {
    let result: GroupFairnessResult | null = null

    beforeAll(async () => {
      result = await resultOf()
    }, SCENARIO_TIMEOUT_MS)

    function measured(): GroupFairnessResult {
      if (!result) throw new Error("The scenario did not run")

      return result
    }

    test("every job enqueued runs exactly once and completes in pg-boss", () => {
      const { enqueuedKeys, runsPerKey, counts, samples, interactiveJobs, sweep } = measured()

      expect(enqueuedKeys.length).toBeGreaterThan(
        INTEGRATION_SIZE.entityOneJobs + INTEGRATION_SIZE.entityTwoJobs
      )
      expect([...runsPerKey.keys()].toSorted()).toEqual(enqueuedKeys.toSorted())
      expect([...runsPerKey.values()].every((runs) => runs === 1)).toBe(true)
      expect(counts.bulk).toEqual({
        completed: INTEGRATION_SIZE.entityOneJobs + INTEGRATION_SIZE.entityTwoJobs,
        total: INTEGRATION_SIZE.entityOneJobs + INTEGRATION_SIZE.entityTwoJobs
      })
      expect(counts.interactive).toEqual({
        completed: interactiveJobs.length,
        total: interactiveJobs.length
      })
      expect(counts.scheduled).toEqual({ completed: 1, total: 1 })
      expect(interactiveJobs.length).toBeGreaterThan(0)
      expect(sweep).not.toBeNull()
      expect(samples.length).toBeGreaterThan(0)
    })

    test(`entity 1 never has more than ${GROUP_CONCURRENCY} bulk jobs running across both instances`, () => {
      const { maxEntityOneActive, sampledMaxEntityOneActive } = measured()

      expect(sampledMaxEntityOneActive).toBeLessThanOrEqual(GROUP_CONCURRENCY)
      expect(maxEntityOneActive).toBeLessThanOrEqual(GROUP_CONCURRENCY)
    })

    test("every entity 2 job completes while entity 1 still has jobs pending", () => {
      const { entityTwoJobs } = measured()

      expect(entityTwoJobs).toHaveLength(INTEGRATION_SIZE.entityTwoJobs)

      for (const job of entityTwoJobs) {
        expect(job.entityOnePendingAtFinish, job.key).toBeGreaterThan(0)
      }
    })

    // Measured against entity 1's backlog rather than every bulk job: entity 2's short tail is
    // committed after the first interactive jobs, so on a shared queue an interactive job would
    // still find some of it pending and pass without any isolation.
    test("every interactive job starts while entity 1 still has bulk jobs pending", () => {
      for (const job of measured().interactiveJobs) {
        expect(job.entityOnePendingAtStart, job.key).toBeGreaterThan(0)
      }
    })

    test("the sweep starts while entity 1 still has bulk jobs pending", () => {
      expect(measured().sweep?.entityOnePendingAtStart).toBeGreaterThan(0)
    })
  })
}
