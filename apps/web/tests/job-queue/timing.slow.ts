import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { formatHostReport, formatLatency, formatTable, readHostReport } from "./support/loadReport"
import {
  GROUP_CONCURRENCY,
  type GroupFairnessResult,
  runGroupFairness
} from "./support/proofs/groupFairness"
import {
  ENTITY_ONE_BACKLOG_FLOOR,
  FULL_SIZE,
  type GroupFairnessTimings,
  readGroupFairnessTimings
} from "./support/proofs/groupFairnessTimings"
import {
  type LimiterLatencyLoad,
  type LimiterLatencyResult,
  measureLimiterLatency
} from "./support/proofs/limiterLatency"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"

const THRESHOLDS = {
  interactiveP95Ms: 1_000,
  interactiveMaxMs: 2_000,
  sweepStartMs: 2_000,
  entityTwoCompletionMs: 5_000,
  limiterP95Ms: 5
}

// Proof 5's limiter threshold names a rate and no key spread, so it is judged on one hot key, where
// every check waits for the one before it to release the key's row. 100 keys, a spread per-address
// limits would see, are recorded beside it without a threshold.
const LIMITER_SPREAD: LimiterLatencyLoad = {
  ratePerSecond: 500,
  durationSeconds: 20,
  warmUpSeconds: 2,
  keys: 100
}

const LIMITER_HOT_KEY: LimiterLatencyLoad = { ...LIMITER_SPREAD, keys: 1 }

type Threshold =
  "groupCap" | "interactiveP95" | "interactiveMax" | "sweepStart" | "entityTwoCompletion"

const THRESHOLD_NAMES: Record<Threshold, string> = {
  groupCap: `entity 1 never has more than ${GROUP_CONCURRENCY} jobs running across both instances`,
  interactiveP95: `interactive start latency p95 is at most ${THRESHOLDS.interactiveP95Ms} ms`,
  interactiveMax: `interactive start latency max is at most ${THRESHOLDS.interactiveMaxMs} ms`,
  sweepStart: `a sweep enqueued mid-run starts within ${THRESHOLDS.sweepStartMs} ms`,
  entityTwoCompletion: `entity 2's ${FULL_SIZE.entityTwoJobs} jobs complete within ${THRESHOLDS.entityTwoCompletionMs} ms of enqueue`
}

const THRESHOLD_ORDER: Threshold[] = [
  "groupCap",
  "interactiveP95",
  "interactiveMax",
  "sweepStart",
  "entityTwoCompletion"
]

type Judgement = { value: number; limit: number; isPassed: boolean }

type MeasuredTimings = {
  result: GroupFairnessResult
  timings: GroupFairnessTimings
}

let publicTablesBefore: string[] = []

beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()
  console.info(formatHostReport(await readHostReport()))
})

afterAll(async () => {
  await dropSpikeSchemas()

  expect(await listSpikeSchemas()).toEqual([])
  expect(await listPublicTables()).toEqual(publicTablesBefore)
})

describe("the Postgres limiter's check latency at 500 checks a second", () => {
  let spread: LimiterLatencyResult | null = null
  let hotKey: LimiterLatencyResult | null = null

  beforeAll(async () => {
    spread = await measureLimiterLatency("spread", LIMITER_SPREAD)
    hotKey = await measureLimiterLatency("hot", LIMITER_HOT_KEY)
    console.info(formatLimiter([spread, hotKey]))
  })

  test(`every check over ${LIMITER_SPREAD.keys} keys returns a decision, recorded without a threshold`, () => {
    if (!spread) throw new Error("The spread-key run did not happen")

    expect(spread.schedule.failures).toEqual([])
    expect(spread.latencyMs.count).toBe(
      LIMITER_SPREAD.ratePerSecond * LIMITER_SPREAD.durationSeconds
    )
  })

  // A `test.fails` passes on any failure, so the hot-key run's own soundness is asserted here,
  // where a broken run cannot pass for the accepted miss.
  test("every check on one hot key returns a decision", () => {
    if (!hotKey) throw new Error("The hot-key run did not happen")

    expect(hotKey.schedule.failures).toEqual([])
    expect(hotKey.latencyMs.count).toBe(
      LIMITER_HOT_KEY.ratePerSecond * LIMITER_HOT_KEY.durationSeconds
    )
  })

  test.fails(
    `GAP-126: a check on one hot key takes p95 at most ${THRESHOLDS.limiterP95Ms} ms`,
    () => {
      expect(hotKey?.latencyMs.p95).toBeLessThanOrEqual(THRESHOLDS.limiterP95Ms)
    }
  )
})

describe("proof 3 at full size", () => {
  let measured: MeasuredTimings | null = null

  beforeAll(async () => {
    const result = await runGroupFairness(FULL_SIZE)

    measured = { result, timings: readGroupFairnessTimings(result, FULL_SIZE) }
    console.info(formatGroupFairness(measured))
  })

  function timingsOf(): MeasuredTimings {
    if (!measured) throw new Error("The full-size run did not happen")

    return measured
  }

  test("every job runs exactly once, and the thresholds' window holds jobs", () => {
    const { result, timings } = timingsOf()

    expect([...result.runsPerKey.keys()].toSorted()).toEqual(result.enqueuedKeys.toSorted())
    expect([...result.runsPerKey.values()].every((runs) => runs === 1)).toBe(true)
    expect(result.counts.bulk?.completed).toBe(FULL_SIZE.entityOneJobs + FULL_SIZE.entityTwoJobs)
    expect(timings.interactive.enqueuedInWindow).toBeGreaterThan(0)
    expect(timings.sweep.isEnqueuedInWindow).toBe(true)
  })

  for (const threshold of THRESHOLD_ORDER) {
    test(THRESHOLD_NAMES[threshold], () => {
      const { value, limit, isPassed } = judge(timingsOf().timings)[threshold]

      expect(isPassed, `${value} against ${limit}`).toBe(true)
    })
  }
})

// Each threshold holds while entity 1 has more than the floor pending: entity 2's jobs must also
// all complete inside that window, so a job finishing after it counts as missing the 5 s.
function judge(timings: GroupFairnessTimings): Record<Threshold, Judgement> {
  const within = (value: number, limit: number): Judgement => ({
    value: Math.round(value),
    limit,
    isPassed: value <= limit
  })
  const entityTwo = timings.entityTwo
  const isEntityTwoInWindow = entityTwo.completedInWindow === FULL_SIZE.entityTwoJobs

  return {
    groupCap: within(timings.entityOne.maxRunning, GROUP_CONCURRENCY),
    interactiveP95: within(timings.interactive.startLatencyMs.p95, THRESHOLDS.interactiveP95Ms),
    interactiveMax: within(timings.interactive.startLatencyMs.max, THRESHOLDS.interactiveMaxMs),
    sweepStart: within(timings.sweep.startLatencyMs, THRESHOLDS.sweepStartMs),
    entityTwoCompletion: within(
      isEntityTwoInWindow ? entityTwo.slowestCompletionMs : Number.POSITIVE_INFINITY,
      THRESHOLDS.entityTwoCompletionMs
    )
  }
}

function formatGroupFairness({ result, timings: measuredTimings }: MeasuredTimings): string {
  const seconds = (milliseconds: number): string =>
    Number.isFinite(milliseconds) ? (milliseconds / 1_000).toFixed(1) : "never"
  const timings = formatTable(
    `Proof 3 at full size: ${FULL_SIZE.entityOneJobs} + ${FULL_SIZE.entityTwoJobs} bulk jobs, thresholds while entity 1 has more than ${ENTITY_ONE_BACKLOG_FLOOR} pending (window end, s from the first enqueue)`,
    [
      "Window end s",
      "Interactive (in window)",
      "Interactive ms p50 / p95 / p99",
      "Max",
      "Sweep ms",
      "Entity 2 slowest ms",
      "Entity 2 done in window",
      "Entity 1 max running",
      "Entity 1 jobs/s",
      "Entity 1 drained s",
      "Run s"
    ],
    [
      [
        seconds(measuredTimings.windowEndMs),
        String(measuredTimings.interactive.enqueuedInWindow),
        formatLatency(measuredTimings.interactive.startLatencyMs),
        String(measuredTimings.interactive.startLatencyMs.max),
        String(Math.round(measuredTimings.sweep.startLatencyMs)),
        String(Math.round(measuredTimings.entityTwo.slowestCompletionMs)),
        `${measuredTimings.entityTwo.completedInWindow} of ${FULL_SIZE.entityTwoJobs}`,
        String(measuredTimings.entityOne.maxRunning),
        measuredTimings.entityOne.jobsPerSecond.toFixed(1),
        seconds(measuredTimings.entityOne.lastFinishMs),
        seconds(result.durationMs)
      ]
    ]
  )
  const judgements = judge(measuredTimings)
  const verdicts = formatTable("Proof 3 at full size: thresholds", THRESHOLD_ORDER, [
    THRESHOLD_ORDER.map((threshold) => formatJudgement(judgements[threshold]))
  ])

  return `${timings}\n\n${verdicts}`
}

function formatLimiter(readings: LimiterLatencyResult[]): string {
  return formatTable(
    `Proof 5: the Postgres limiter's check latency in ms, ${LIMITER_SPREAD.ratePerSecond} checks a second for ${LIMITER_SPREAD.durationSeconds} s`,
    [
      "Keys",
      "Checks",
      "Rate/s",
      "Late max ms",
      "p50 / p95 / p99",
      "Max",
      "Admitted",
      `p95 <= ${THRESHOLDS.limiterP95Ms} ms`
    ],
    readings.map(({ keys, schedule, latencyMs, admitted }) => [
      String(keys),
      String(latencyMs.count),
      schedule.achievedPerSecond.toFixed(1),
      String(Math.round(schedule.maxLatenessMs)),
      formatLatency(latencyMs),
      String(latencyMs.max),
      String(admitted),
      keys === 1
        ? `${latencyMs.p95 <= THRESHOLDS.limiterP95Ms ? "pass" : "FAIL"} (GAP-126, accepted)`
        : "recorded only"
    ])
  )
}

function formatJudgement({ value, limit, isPassed }: Judgement): string {
  return `${isPassed ? "pass" : "FAIL"} ${Number.isFinite(value) ? value : "never"} of ${limit}`
}
