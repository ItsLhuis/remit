import { beforeAll, describe, expect, test } from "vitest"

import { type UnservedQueueProbe } from "../pgBossArm"
import {
  DEFAULT_ATTEMPTS,
  JOB_ID_SHAPES,
  type JobIdShape,
  type MetricsResult,
  OVERRIDE_ATTEMPTS,
  OVERRIDE_BACKOFF_FACTOR,
  PRODUCTION_RETENTION,
  type PendingDuplicateResult,
  RETRY_JOB_NAMES,
  type RetentionResult,
  type RetriedJob,
  type RetriesResult,
  runJobIdProbes,
  runMetrics,
  runPendingDuplicate,
  runRetention,
  runRetries,
  runUnhandledName,
  runUnservedQueue,
  type UnhandledNameResult
} from "../proofs/workerBehaviours"
import { type ArmName, type JobIdProbe } from "../queueArm"

const SCENARIOS_TIMEOUT_MS = 300_000

// BullMQ counts jobs when asked; pg-boss serves counts its monitor cached, which the reader refreshes
// every second here and every minute by default. A bound of a few refreshes tells the two apart.
const COUNTS_LAG_LIMIT_MS = 5_000

const UNSERVED_QUEUE_WAIT_MS = 3_000

type Behaviour = "completedCountCap"

// The measured gaps, kept as a hand-written list rather than derived: an arm whose behaviour starts
// passing makes its `test.fails` fail, which is the signal to move it off this list.
const KNOWN_GAPS: Record<ArmName, Partial<Record<Behaviour, string>>> = {
  A: {},
  B: {},
  C: { completedCountCap: "GAP-116" }
}

// What each back end does with each id shape, recorded by running it: the expectation is the
// measurement, so a back end that changes its rules fails here.
const BULLMQ_ID_OUTCOMES: Record<JobIdShape, JobIdProbe["outcome"]> = {
  colon: "refused",
  threeColonParts: "accepted",
  allDigits: "refused",
  empty: "accepted",
  plainText: "accepted",
  nameBasedUuid: "accepted"
}

const EXPECTED_ID_OUTCOMES: Record<ArmName, Record<JobIdShape, JobIdProbe["outcome"]>> = {
  A: BULLMQ_ID_OUTCOMES,
  B: BULLMQ_ID_OUTCOMES,
  C: {
    colon: "refused",
    threeColonParts: "refused",
    allDigits: "refused",
    empty: "refused",
    plainText: "refused",
    nameBasedUuid: "accepted"
  }
}

export type WorkerBehaviourResults = {
  retries: RetriesResult
  pendingDuplicate: PendingDuplicateResult
  jobIdProbes: Record<JobIdShape, JobIdProbe>
  retention: RetentionResult
  unhandledName: UnhandledNameResult
  metrics: MetricsResult
}

export type WorkerBehaviourScenarios = {
  resultsOf(armName: ArmName): Promise<WorkerBehaviourResults>
  unservedQueue(): Promise<UnservedQueueProbe>
}

// One scenario at a time: on arms A and B every arm instance runs its own outbox relay, and two
// relays of one arm would publish each other's rows through queues configured for the other.
export async function runWorkerBehaviourScenarios(
  armName: ArmName
): Promise<WorkerBehaviourResults> {
  return {
    retries: await runRetries(armName),
    pendingDuplicate: await runPendingDuplicate(armName),
    jobIdProbes: await runJobIdProbes(armName),
    retention: await runRetention(armName),
    unhandledName: await runUnhandledName(armName),
    metrics: await runMetrics(armName)
  }
}

export const WORKER_BEHAVIOUR_SCENARIOS: WorkerBehaviourScenarios = {
  resultsOf: runWorkerBehaviourScenarios,
  unservedQueue: () => runUnservedQueue(UNSERVED_QUEUE_WAIT_MS)
}

// Proof 4's behaviours 1 to 5, 11 and 12 for `arms`, on results run here or already running
// elsewhere.
export function defineWorkerBehavioursSuite(
  arms: ArmName[],
  scenarios: WorkerBehaviourScenarios
): void {
  describe.each(arms)("worker behaviours on arm %s", (armName) => {
    let results: WorkerBehaviourResults | null = null

    beforeAll(async () => {
      results = await scenarios.resultsOf(armName)
    }, SCENARIOS_TIMEOUT_MS)

    function measured(): WorkerBehaviourResults {
      if (!results) throw new Error(`The scenarios did not run on arm ${armName}`)

      return results
    }

    function retried(name: keyof typeof RETRY_JOB_NAMES): RetriedJob {
      return measured().retries.jobs[RETRY_JOB_NAMES[name]]
    }

    test(`a job fails ${DEFAULT_ATTEMPTS} times by default, each retry waiting at least twice as long as the one before, on arm ${armName}`, () => {
      const { backoffBaseMs } = measured().retries
      const job = retried("defaultPolicy")

      expect(job.attemptStartsMs).toHaveLength(DEFAULT_ATTEMPTS)
      expect(new Set(job.jobIds).size).toBe(1)
      expectBackoffFloors(job.gapsMs, backoffBaseMs)
    })

    test(`a per-job override sets the attempts and the backoff on arm ${armName}`, () => {
      const { backoffBaseMs } = measured().retries
      const job = retried("overridePolicy")

      expect(job.attemptStartsMs).toHaveLength(OVERRIDE_ATTEMPTS)
      expectBackoffFloors(job.gapsMs, backoffBaseMs * OVERRIDE_BACKOFF_FACTOR)
    })

    test(`every failed attempt is signalled and only the last one is final on arm ${armName}`, () => {
      const signals = (job: RetriedJob) =>
        job.failures.map(({ attempt, attempts, isFinal }) => ({ attempt, attempts, isFinal }))

      expect(signals(retried("defaultPolicy"))).toEqual(
        Array.from({ length: DEFAULT_ATTEMPTS }, (_, index) => ({
          attempt: index + 1,
          attempts: DEFAULT_ATTEMPTS,
          isFinal: index === DEFAULT_ATTEMPTS - 1
        }))
      )
      expect(signals(retried("overridePolicy"))).toEqual(
        Array.from({ length: OVERRIDE_ATTEMPTS }, (_, index) => ({
          attempt: index + 1,
          attempts: OVERRIDE_ATTEMPTS,
          isFinal: index === OVERRIDE_ATTEMPTS - 1
        }))
      )
      expect(signals(retried("recovers"))).toEqual([
        { attempt: 1, attempts: DEFAULT_ATTEMPTS, isFinal: false }
      ])
    })

    test(`the exhausted handler runs once after the final failure and never after a recovered retry on arm ${armName}`, () => {
      const defaultPolicy = retried("defaultPolicy")
      const overridePolicy = retried("overridePolicy")
      const recovers = retried("recovers")

      expect(defaultPolicy.exhaustedJobIds).toEqual(defaultPolicy.jobIds.slice(0, 1))
      expect(overridePolicy.exhaustedJobIds).toEqual(overridePolicy.jobIds.slice(0, 1))
      expect(recovers.attemptStartsMs).toHaveLength(2)
      expect(recovers.isCompleted).toBe(true)
      expect(recovers.exhaustedJobIds).toEqual([])
    })

    test(`a re-enqueue with the same deterministic id collapses while the job is pending on arm ${armName}`, () => {
      const { countsWhilePending, runs, countsAfterRun } = measured().pendingDuplicate

      expect(countsWhilePending).toEqual({ completed: 0, total: 1 })
      expect(runs).toBe(1)
      expect(countsAfterRun).toEqual({ completed: 1, total: 1 })
    })

    test(`records the job id shapes the back end refuses on arm ${armName}`, () => {
      const probes = measured().jobIdProbes
      const outcomes = Object.fromEntries(
        Object.entries(probes).map(([shape, probe]) => [shape, probe.outcome])
      )

      expect(outcomes).toEqual(EXPECTED_ID_OUTCOMES[armName])
      expect(probes.nameBasedUuid).toEqual({
        outcome: "accepted",
        storedId: JOB_ID_SHAPES.nameBasedUuid
      })
    })

    test(`completed jobs are kept 24 h and failed jobs 7 days, read back from the back end, on arm ${armName}`, () => {
      const { reading } = measured().retention

      expect(reading.completedAgeSeconds).toBe(PRODUCTION_RETENTION.completedAgeSeconds)
      expect(reading.failedAgeSeconds).toBe(PRODUCTION_RETENTION.failedAgeSeconds)
    })

    // A `test.fails` passes on any failure, so the run's own soundness is asserted here, where a
    // broken run cannot pass for a missing count cap.
    test(`every job of the capped retention queue completed on arm ${armName}`, () => {
      const { cappedQueue } = measured().retention

      expect(cappedQueue.counts.completed).toBeGreaterThanOrEqual(cappedQueue.completedCount)
      expect(cappedQueue.counts.total).toBe(cappedQueue.counts.completed)
    })

    behaviourTest(
      armName,
      "completedCountCap",
      "completed jobs are capped at a count, stored and enforced",
      () => {
        const { reading, cappedQueue } = measured().retention

        expect(reading.completedCount).toBe(PRODUCTION_RETENTION.completedCount)
        expect(cappedQueue.counts.completed).toBe(cappedQueue.completedCount)
      }
    )

    test(`a job name with no handler fails rather than completing on arm ${armName}`, () => {
      const { completedNames, failures } = measured().unhandledName

      expect(completedNames).toEqual(["known"])
      expect(failures).toEqual([
        expect.objectContaining({
          name: "unknown",
          isFinal: true,
          message: 'No handler registered for job "unknown"'
        })
      ])
    })

    test(`per-state counts and scheduled-job stats are read from an instance that runs no worker on arm ${armName}`, () => {
      const { stateCounts, stats, runStartedAtSeconds, readAtSeconds } = measured().metrics

      expect(stateCounts.counts).toEqual({ waiting: 3, active: 1, delayed: 1, failed: 1 })
      expect(stats).toEqual({ completed: 2, failed: 1, lastSuccessAt: expect.any(Number) })
      expect(stats.lastSuccessAt).toBeGreaterThanOrEqual(runStartedAtSeconds)
      expect(stats.lastSuccessAt).toBeLessThanOrEqual(readAtSeconds)
    })

    test(`the counts the reader sees follow a drained queue within ${COUNTS_LAG_LIMIT_MS} ms on arm ${armName}`, () => {
      expect(measured().metrics.msUntilCurrent).toBeLessThanOrEqual(COUNTS_LAG_LIMIT_MS)
    })
  })

  describe.runIf(arms.includes("C"))("a job name with a queue of its own on arm C", () => {
    test("records that a job on a queue no worker serves is never failed, and a send to a queue never created is refused", async () => {
      const probe = await scenarios.unservedQueue()

      expect(probe.stateAfterWait).toBe("created")
      expect(probe.sendToMissingQueue.outcome).toBe("refused")
    })
  })
}

// Retry n waits at least `base * 2^(n-1)`: exactly that on BullMQ, and between that and twice it on
// pg-boss, so each floor doubles and the gaps grow.
function expectBackoffFloors(gapsMs: number[], baseMs: number): void {
  gapsMs.forEach((gapMs, index) => {
    expect(gapMs, `retry ${index + 1}`).toBeGreaterThanOrEqual(baseMs * 2 ** index)
  })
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
