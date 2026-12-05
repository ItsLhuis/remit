import { performance } from "node:perf_hooks"

import { type LatencySummary, summarizeLatencies } from "../loadReport"
import { createPostgresRateLimitAdapter } from "../postgresRateLimit"
import { runAtSteadyRate, type SteadyRateReading } from "../steadyRate"

// A sign-in limit's shape, 10 a minute per key. The window outlasts the run, so after its first 10
// checks a key refuses, which costs the same statement as admitting.
const LIMIT = { max: 10, windowMs: 60_000 }

export type LimiterLatencyLoad = {
  ratePerSecond: number
  durationSeconds: number
  warmUpSeconds: number
  keys: number
}

export type LimiterLatencyResult = {
  keys: number
  schedule: SteadyRateReading
  latencyMs: LatencySummary
  admitted: number
}

// Checks at a steady rate from this process, through the integration suite's postgres.js pool (10
// connections), with the keys taken in turn. A warm-up at the same rate runs first and is not
// measured, so the pool's connections are open before the first measured check. One key serialises
// every check on its row's lock; many keys spread them over as many rows.
export async function measureLimiterLatency(
  label: string,
  load: LimiterLatencyLoad
): Promise<LimiterLatencyResult> {
  const limiter = createPostgresRateLimitAdapter()
  const keyOf = (index: number): string => `limiter-latency:${label}:${index % load.keys}`

  await runAtSteadyRate({
    ratePerSecond: load.ratePerSecond,
    count: load.ratePerSecond * load.warmUpSeconds,
    run: async (index) => {
      await limiter.consume(`${keyOf(index)}:warm-up`, LIMIT.max, LIMIT.windowMs)
    }
  })

  const latenciesMs: number[] = []
  let admitted = 0
  const schedule = await runAtSteadyRate({
    ratePerSecond: load.ratePerSecond,
    count: load.ratePerSecond * load.durationSeconds,
    run: async (index) => {
      const startedAt = performance.now()
      const result = await limiter.consume(keyOf(index), LIMIT.max, LIMIT.windowMs)

      latenciesMs.push(performance.now() - startedAt)

      if (result.allowed) admitted += 1
    }
  })

  return { keys: load.keys, schedule, latencyMs: summarizeLatencies(latenciesMs), admitted }
}
