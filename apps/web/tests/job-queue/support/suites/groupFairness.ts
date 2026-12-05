import { beforeAll, describe, expect, test } from "vitest"

import {
  GROUP_CONCURRENCY,
  type GroupFairnessOptions,
  type GroupFairnessResult,
  runGroupFairness
} from "../proofs/groupFairness"
import { type ArmName } from "../queueArm"

const SCENARIO_TIMEOUT_MS = 240_000

export const INTEGRATION_SIZE: GroupFairnessOptions = {
  entityOneJobs: 200,
  entityTwoJobs: 20,
  handlerMs: 50,
  interactiveIntervalMs: 200
}

type Invariant = "groupCap" | "entityTwoInterleaved" | "interactiveIsolated" | "sweepIsolated"

// The measured gaps, kept as a hand-written list rather than derived: an arm whose invariant starts
// passing makes its `test.fails` fail, which is the signal to move it off this list.
const KNOWN_GAPS: Record<ArmName, Partial<Record<Invariant, string>>> = {
  A: { groupCap: "GAP-115", entityTwoInterleaved: "GAP-115" },
  B: { groupCap: "GAP-115", entityTwoInterleaved: "GAP-115" },
  C: {}
}

export function runIntegrationSizeGroupFairness(armName: ArmName): Promise<GroupFairnessResult> {
  return runGroupFairness(armName, INTEGRATION_SIZE)
}

// Proof 3's tests for `arms`, on the result `resultOf` gives for each: a run started here or one
// already running elsewhere.
export function defineGroupFairnessSuite(
  arms: ArmName[],
  resultOf: (armName: ArmName) => Promise<GroupFairnessResult>
): void {
  describe.each(arms)("group concurrency and fairness on arm %s", (armName) => {
    let result: GroupFairnessResult | null = null

    beforeAll(async () => {
      result = await resultOf(armName)
    }, SCENARIO_TIMEOUT_MS)

    function measured(): GroupFairnessResult {
      if (!result) throw new Error(`The scenario did not run on arm ${armName}`)

      return result
    }

    // A `test.fails` passes on any failure, so the run's own soundness is asserted here, where a
    // broken run cannot pass for a missing behaviour.
    test("every job enqueued runs exactly once and completes in the back end", () => {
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

    invariantTest(
      armName,
      "groupCap",
      `entity 1 never has more than ${GROUP_CONCURRENCY} bulk jobs running across both instances`,
      () => {
        const { maxEntityOneActive, sampledMaxEntityOneActive } = measured()

        expect(sampledMaxEntityOneActive).toBeLessThanOrEqual(GROUP_CONCURRENCY)
        expect(maxEntityOneActive).toBeLessThanOrEqual(GROUP_CONCURRENCY)
      }
    )

    invariantTest(
      armName,
      "entityTwoInterleaved",
      "every entity 2 job completes while entity 1 still has jobs pending",
      () => {
        const { entityTwoJobs } = measured()

        expect(entityTwoJobs).toHaveLength(INTEGRATION_SIZE.entityTwoJobs)

        for (const job of entityTwoJobs) {
          expect(job.entityOnePendingAtFinish, job.key).toBeGreaterThan(0)
        }
      }
    )

    // Measured against entity 1's backlog rather than every bulk job: entity 2's short tail is
    // committed after the first interactive jobs, so on a shared queue an interactive job would
    // still find some of it pending and pass without any isolation.
    invariantTest(
      armName,
      "interactiveIsolated",
      "every interactive job starts while entity 1 still has bulk jobs pending",
      () => {
        for (const job of measured().interactiveJobs) {
          expect(job.entityOnePendingAtStart, job.key).toBeGreaterThan(0)
        }
      }
    )

    invariantTest(
      armName,
      "sweepIsolated",
      "the sweep starts while entity 1 still has bulk jobs pending",
      () => {
        expect(measured().sweep?.entityOnePendingAtStart).toBeGreaterThan(0)
      }
    )
  })
}

function invariantTest(
  armName: ArmName,
  invariant: Invariant,
  name: string,
  assertInvariant: () => void
): void {
  const gap = KNOWN_GAPS[armName][invariant]

  if (gap) {
    test.fails(`${gap}: ${name} on arm ${armName}`, assertInvariant)
  } else {
    test(`${name} on arm ${armName}`, assertInvariant)
  }
}
