import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

export type SteadyRateOptions = {
  ratePerSecond: number
  count: number
  run: (index: number) => Promise<void>
}

// `maxLatenessMs` is how far behind its slot the latest-started call began, and `achievedPerSecond`
// the rate the calls actually started at.
export type SteadyRateReading = {
  count: number
  wallMs: number
  achievedPerSecond: number
  maxLatenessMs: number
  failures: unknown[]
}

// Each call has a slot at `index / ratePerSecond` seconds from the start and is started without
// waiting for the calls before it, so a slow call never holds back the next one. The loop wakes for
// the next slot and starts every call already due: a timer can fire late (about 15 ms on a Windows
// host whose timer resolution nothing raised), and catching up keeps the rate rather than drifting,
// at the cost of a few calls starting together.
export async function runAtSteadyRate({
  ratePerSecond,
  count,
  run
}: SteadyRateOptions): Promise<SteadyRateReading> {
  const periodMs = 1_000 / ratePerSecond
  const calls: Promise<void>[] = []
  const failures: unknown[] = []
  const startedAt = performance.now()
  let maxLatenessMs = 0
  let next = 0

  while (next < count) {
    const now = performance.now()

    while (next < count && startedAt + next * periodMs <= now) {
      maxLatenessMs = Math.max(maxLatenessMs, now - (startedAt + next * periodMs))
      calls.push(run(next).catch((error: unknown) => void failures.push(error)))
      next += 1
    }

    if (next < count) await delay(Math.max(0, startedAt + next * periodMs - performance.now()))
  }

  const lastStartedMs = performance.now() - startedAt

  await Promise.all(calls)

  return {
    count,
    wallMs: performance.now() - startedAt,
    achievedPerSecond: count > 1 ? ((count - 1) * 1_000) / lastStartedMs : count,
    maxLatenessMs,
    failures
  }
}
