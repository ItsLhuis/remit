import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { selectArms } from "./support/arms"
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
import { type ArmName } from "./support/queueArm"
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

// Proof 5's limiter threshold names a rate and no key spread. It is judged over 100 keys, a spread
// per-address limits would see; one hot key is recorded beside it without a threshold, since every
// check on one key waits for the one before it to release the key's row.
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

// The measured misses, kept as a hand-written list rather than derived: a threshold an arm starts
// meeting makes its `test.fails` fail, which is the signal to move it off this list.
const KNOWN_GAPS: Record<ArmName, Partial<Record<Threshold, string>>> = {
  A: { groupCap: "GAP-115", entityTwoCompletion: "GAP-115" },
  B: { groupCap: "GAP-115", entityTwoCompletion: "GAP-115" },
  C: {}
}

type Judgement = { value: number; limit: number; isPassed: boolean }

type ArmTimings = {
  armName: ArmName
  result: GroupFairnessResult
  timings: GroupFairnessTimings
}

const armTimings: ArmTimings[] = []
let publicTablesBefore: string[] = []

beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()
  console.info(formatHostReport(await readHostReport()))
})

afterAll(async () => {
  if (armTimings.length > 0) console.info(formatGroupFairness(armTimings))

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

  test(`a check takes p95 at most ${THRESHOLDS.limiterP95Ms} ms over ${LIMITER_SPREAD.keys} keys`, () => {
    if (!spread) throw new Error("The spread-key run did not happen")

    expect(spread.schedule.failures).toEqual([])
    expect(spread.latencyMs.p95).toBeLessThanOrEqual(THRESHOLDS.limiterP95Ms)
  })

  test("every check on one hot key returns a decision, recorded without a threshold", () => {
    if (!hotKey) throw new Error("The hot-key run did not happen")

    expect(hotKey.schedule.failures).toEqual([])
    expect(hotKey.latencyMs.count).toBe(
      LIMITER_HOT_KEY.ratePerSecond * LIMITER_HOT_KEY.durationSeconds
    )
  })
})

describe.each(selectArms())("proof 3 at full size on arm %s", (armName) => {
  let measured: ArmTimings | null = null

  beforeAll(async () => {
    const result = await runGroupFairness(armName, FULL_SIZE)

    measured = { armName, result, timings: readGroupFairnessTimings(result, FULL_SIZE) }
    armTimings.push(measured)
    console.info(formatGroupFairness([measured]))
  })

  function timingsOf(): ArmTimings {
    if (!measured) throw new Error(`The full-size run did not happen on arm ${armName}`)

    return measured
  }

  // A `test.fails` passes on any failure, so the run's own soundness is asserted here, where a
  // broken run cannot pass for a missed threshold.
  test(`every job runs exactly once, and the thresholds' window holds jobs, on arm ${armName}`, () => {
    const { result, timings } = timingsOf()

    expect([...result.runsPerKey.keys()].toSorted()).toEqual(result.enqueuedKeys.toSorted())
    expect([...result.runsPerKey.values()].every((runs) => runs === 1)).toBe(true)
    expect(result.counts.bulk?.completed).toBe(FULL_SIZE.entityOneJobs + FULL_SIZE.entityTwoJobs)
    expect(timings.interactive.enqueuedInWindow).toBeGreaterThan(0)
    expect(timings.sweep.isEnqueuedInWindow).toBe(true)
  })

  for (const threshold of THRESHOLD_ORDER) {
    const gap = KNOWN_GAPS[armName][threshold]
    const name = `${THRESHOLD_NAMES[threshold]} on arm ${armName}`
    const assertThreshold = (): void => {
      const { value, limit, isPassed } = judge(timingsOf().timings)[threshold]

      expect(isPassed, `${value} against ${limit}`).toBe(true)
    }

    if (gap) {
      test.fails(`${gap}: ${name}`, assertThreshold)
    } else {
      test(name, assertThreshold)
    }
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

function formatGroupFairness(measuredArms: ArmTimings[]): string {
  const seconds = (milliseconds: number): string =>
    Number.isFinite(milliseconds) ? (milliseconds / 1_000).toFixed(1) : "never"
  const timings = formatTable(
    `Proof 3 at full size: ${FULL_SIZE.entityOneJobs} + ${FULL_SIZE.entityTwoJobs} bulk jobs, thresholds while entity 1 has more than ${ENTITY_ONE_BACKLOG_FLOOR} pending (window end, s from the first enqueue)`,
    [
      "Arm",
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
    measuredArms.map(({ armName, result, timings: armTiming }) => [
      armName,
      seconds(armTiming.windowEndMs),
      String(armTiming.interactive.enqueuedInWindow),
      formatLatency(armTiming.interactive.startLatencyMs),
      String(armTiming.interactive.startLatencyMs.max),
      String(Math.round(armTiming.sweep.startLatencyMs)),
      String(Math.round(armTiming.entityTwo.slowestCompletionMs)),
      `${armTiming.entityTwo.completedInWindow} of ${FULL_SIZE.entityTwoJobs}`,
      String(armTiming.entityOne.maxRunning),
      armTiming.entityOne.jobsPerSecond.toFixed(1),
      seconds(armTiming.entityOne.lastFinishMs),
      seconds(result.durationMs)
    ])
  )
  const verdicts = formatTable(
    "Proof 3 at full size: thresholds",
    ["Arm", ...THRESHOLD_ORDER],
    measuredArms.map(({ armName, timings: armTiming }) => {
      const judgements = judge(armTiming)

      return [
        armName,
        ...THRESHOLD_ORDER.map((threshold) => formatJudgement(judgements[threshold]))
      ]
    })
  )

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
      keys === 1 ? "recorded only" : latencyMs.p95 <= THRESHOLDS.limiterP95Ms ? "pass" : "FAIL"
    ])
  )
}

function formatJudgement({ value, limit, isPassed }: Judgement): string {
  return `${isPassed ? "pass" : "FAIL"} ${Number.isFinite(value) ? value : "never"} of ${limit}`
}
