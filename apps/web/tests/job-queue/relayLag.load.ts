import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { selectArms } from "./support/arms"
import { formatHostReport, formatLatency, formatTable, readHostReport } from "./support/loadReport"
import {
  type RelayLagLoad,
  type RelayLagResult,
  type RelayLagVariant,
  runRelayLag
} from "./support/proofs/relayLag"
import {
  createSpikeSchemas,
  dropSpikeSchemas,
  listPublicTables,
  listSpikeSchemas
} from "./support/spikeSchemas"

// Proof 2's load: 100 business commits a second for 120 s, one event each, then one transaction
// carrying 2,000 events. Handlers do nothing but record their start, and each arm works the queue at
// concurrency 10, ten times what 100 trivial jobs a second need, so the lag measured is delivery.
const LOAD: RelayLagLoad = {
  ratePerSecond: 100,
  durationSeconds: 120,
  burstEvents: 2_000,
  workerConcurrency: 10,
  drainTimeoutMs: 300_000
}

const THRESHOLDS = {
  handlerStartP95Ms: 500,
  handlerStartP99Ms: 2_000,
  burstEnqueuedMs: 30_000,
  addedCommitP95Ms: 5
}

// The sustained rate counts as held when the calls started at no less than this share of it.
const MIN_RATE_SHARE = 0.98

type Threshold =
  | "handlerStartP95"
  | "handlerStartP99"
  | "burstEnqueued"
  | "noLoss"
  | "noDuplicates"
  | "addedCommit"

type Judgement = { value: number; limit: number; isPassed: boolean }

// The measured misses, kept as a hand-written list rather than derived: a threshold an arm starts
// meeting makes its `test.fails` fail, which is the signal to move it off this list.
const KNOWN_GAPS: Record<RelayLagVariant, Partial<Record<Threshold, string>>> = {
  A: {},
  B: {},
  "C-relay": {},
  "C-direct": {}
}

const THRESHOLD_NAMES: Record<Threshold, string> = {
  handlerStartP95: `commit-to-handler-start p95 is at most ${THRESHOLDS.handlerStartP95Ms} ms`,
  handlerStartP99: `commit-to-handler-start p99 is at most ${THRESHOLDS.handlerStartP99Ms} ms`,
  burstEnqueued: `the ${LOAD.burstEvents}-event transaction is fully enqueued within ${THRESHOLDS.burstEnqueuedMs} ms`,
  noLoss: "no committed event is lost",
  noDuplicates: "no event runs twice",
  addedCommit: `the enqueue adds at most ${THRESHOLDS.addedCommitP95Ms} ms to the commit p95`
}

const THRESHOLD_LABELS: Record<Threshold, string> = {
  handlerStartP95: "p95",
  handlerStartP99: "p99",
  burstEnqueued: "Burst enqueued",
  noLoss: "Lost",
  noDuplicates: "Twice",
  addedCommit: "Added commit p95"
}

const THRESHOLD_ORDER: Threshold[] = [
  "handlerStartP95",
  "handlerStartP99",
  "burstEnqueued",
  "noLoss",
  "noDuplicates",
  "addedCommit"
]

const results: RelayLagResult[] = []
let publicTablesBefore: string[] = []

beforeAll(async () => {
  publicTablesBefore = await listPublicTables()
  await createSpikeSchemas()
  console.info(formatHostReport(await readHostReport()))
})

afterAll(async () => {
  if (results.length > 0) console.info(formatResults(results))

  await dropSpikeSchemas()

  expect(await listSpikeSchemas()).toEqual([])
  expect(await listPublicTables()).toEqual(publicTablesBefore)
})

describe.each(selectVariants())("relay lag under load on %s", (variant) => {
  let result: RelayLagResult | null = null

  beforeAll(async () => {
    result = await runRelayLag(variant, LOAD)
    results.push(result)
    console.info(formatResults([result]))
  })

  function measured(): RelayLagResult {
    if (!result) throw new Error(`The load did not run on ${variant}`)

    return result
  }

  // A `test.fails` passes on any failure, so the run's own soundness is asserted here, where a
  // broken run cannot pass for a missed threshold.
  test("every business transaction commits at the sustained rate", () => {
    const { sustained, failedCommits } = measured()

    expect(failedCommits).toBe(0)
    expect(sustained.commitToHandlerStartMs.count).toBeGreaterThan(0)
    expect(sustained.schedule.achievedPerSecond).toBeGreaterThanOrEqual(
      LOAD.ratePerSecond * 2 * MIN_RATE_SHARE
    )
  })

  for (const threshold of THRESHOLD_ORDER) {
    const gap = KNOWN_GAPS[variant][threshold]
    const name = `${THRESHOLD_NAMES[threshold]} on ${variant}`
    const assertThreshold = (): void => {
      const { value, limit, isPassed } = judge(measured())[threshold]

      expect(isPassed, `${value} against ${limit}`).toBe(true)
    }

    if (gap) {
      test.fails(`${gap}: ${name}`, assertThreshold)
    } else {
      test(name, assertThreshold)
    }
  }
})

// Arm C runs twice: fed by the relay as arms A and B are, and sent straight from the transaction.
function selectVariants(): RelayLagVariant[] {
  return selectArms().flatMap((arm): RelayLagVariant[] =>
    arm === "C" ? ["C-relay", "C-direct"] : [arm]
  )
}

// A variant with no relay is enqueued by its commit, so its burst is enqueued at 0 ms.
function judge(result: RelayLagResult): Record<Threshold, Judgement> {
  const { sustained, burst } = result
  const addedCommitMs = sustained.commitMs.p95 - sustained.baselineCommitMs.p95
  const within = (value: number, limit: number): Judgement => ({
    value: Math.round(value * 10) / 10,
    limit,
    isPassed: value <= limit
  })

  return {
    handlerStartP95: within(sustained.commitToHandlerStartMs.p95, THRESHOLDS.handlerStartP95Ms),
    handlerStartP99: within(sustained.commitToHandlerStartMs.p99, THRESHOLDS.handlerStartP99Ms),
    burstEnqueued: within(burst.commitToLastEnqueuedMs ?? 0, THRESHOLDS.burstEnqueuedMs),
    noLoss: within(result.lost, 0),
    noDuplicates: within(result.duplicates, 0),
    addedCommit: within(addedCommitMs, THRESHOLDS.addedCommitP95Ms)
  }
}

function formatResults(measuredResults: RelayLagResult[]): string {
  const round = (value: number): string =>
    Number.isFinite(value) ? String(Math.round(value)) : "never"
  const lag = formatTable(
    "Proof 2: relay lag in ms (p50 / p95 / p99), one clock: the test process",
    [
      "Arm",
      "Wall s",
      "Rate/s",
      "Late max",
      "Commit-to-enqueued",
      "Commit-to-handler-start",
      "Max",
      "Commit p95",
      "Baseline p95",
      "Burst tx",
      "Burst enqueued",
      "Burst drained",
      "Lost",
      "Twice"
    ],
    measuredResults.map(({ variant, sustained, burst, lost, duplicates, wallMs }) => [
      variant,
      round(wallMs / 1_000),
      (sustained.schedule.achievedPerSecond / 2).toFixed(1),
      round(sustained.schedule.maxLatenessMs),
      sustained.commitToEnqueuedMs ? formatLatency(sustained.commitToEnqueuedMs) : "in transaction",
      formatLatency(sustained.commitToHandlerStartMs),
      String(sustained.commitToHandlerStartMs.max),
      String(sustained.commitMs.p95),
      String(sustained.baselineCommitMs.p95),
      round(burst.transactionMs),
      burst.commitToLastEnqueuedMs === null ? "at commit" : round(burst.commitToLastEnqueuedMs),
      round(burst.commitToLastHandlerStartMs),
      String(lost),
      String(duplicates)
    ])
  )
  const verdicts = formatTable(
    "Proof 2: thresholds",
    ["Arm", ...THRESHOLD_ORDER.map((threshold) => THRESHOLD_LABELS[threshold])],
    measuredResults.map((measuredResult) => {
      const judgements = judge(measuredResult)

      return [
        measuredResult.variant,
        ...THRESHOLD_ORDER.map((threshold) => formatJudgement(judgements[threshold]))
      ]
    })
  )

  return `${lag}\n\n${verdicts}`
}

function formatJudgement({ value, limit, isPassed }: Judgement): string {
  return `${isPassed ? "pass" : "FAIL"} ${Number.isFinite(value) ? value : "never"} of ${limit}`
}
