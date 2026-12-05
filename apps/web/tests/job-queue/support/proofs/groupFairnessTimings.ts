import { type LatencySummary, summarizeLatencies } from "../loadReport"

import { type GroupFairnessOptions, type GroupFairnessResult } from "./groupFairness"

// Proof 3's thresholds hold while entity 1 still has more than this many jobs pending.
export const ENTITY_ONE_BACKLOG_FLOOR = 1_000

// Entity 1's 2,000 jobs, then entity 2's 20, as an invoice run would enqueue them. The sweep goes in
// once entity 1 is down to 1,500 pending, so it lands well inside the window the thresholds name,
// and interactive jobs arrive every 200 ms until then. pg-boss runs entity 1 at its group cap of 2,
// bound by its 0.5 s polling, so the run is given 15 minutes to settle.
export const FULL_SIZE: GroupFairnessOptions = {
  entityOneJobs: 2_000,
  entityTwoJobs: 20,
  handlerMs: 50,
  interactiveIntervalMs: 200,
  sweepAtEntityOnePending: 1_500,
  settleTimeoutMs: 900_000
}

// Times in milliseconds from the start of the run. `windowEndMs` is when entity 1's jobs not yet
// started fell to the floor; a job enqueued before it was enqueued while the thresholds apply.
export type GroupFairnessTimings = {
  windowEndMs: number
  interactive: { enqueuedInWindow: number; startLatencyMs: LatencySummary }
  sweep: { isEnqueuedInWindow: boolean; startLatencyMs: number }
  entityTwo: { slowestCompletionMs: number; completedInWindow: number }
  entityOne: {
    maxRunning: number
    firstStartMs: number
    lastFinishMs: number
    jobsPerSecond: number
  }
}

// "Pending" counts entity 1's jobs not yet started whether or not their transaction has committed:
// the run is still enqueueing in its first second, when a count of committed jobs would put the
// whole backlog outside the window.
export function readGroupFairnessTimings(
  result: GroupFairnessResult,
  options: GroupFairnessOptions
): GroupFairnessTimings {
  const starts = result.entityOneStartsMs.toSorted((left, right) => left - right)
  const windowEndMs =
    starts[options.entityOneJobs - ENTITY_ONE_BACKLOG_FLOOR - 1] ?? Number.POSITIVE_INFINITY
  const interactiveInWindow = result.interactiveJobs.filter((job) => job.enqueuedAtMs < windowEndMs)
  const firstStartMs = starts[0] ?? Number.NaN
  const lastFinishMs = Math.max(...result.entityOneFinishesMs)

  return {
    windowEndMs,
    interactive: {
      enqueuedInWindow: interactiveInWindow.length,
      startLatencyMs: summarizeLatencies(
        interactiveInWindow.map((job) => job.startedAtMs - job.enqueuedAtMs)
      )
    },
    sweep: {
      isEnqueuedInWindow: (result.sweep?.enqueuedAtMs ?? Number.POSITIVE_INFINITY) < windowEndMs,
      startLatencyMs: result.sweep
        ? result.sweep.startedAtMs - result.sweep.enqueuedAtMs
        : Number.POSITIVE_INFINITY
    },
    entityTwo: {
      slowestCompletionMs: Math.max(
        ...result.entityTwoJobs.map((job) => job.finishedAtMs - job.enqueuedAtMs)
      ),
      completedInWindow: result.entityTwoJobs.filter((job) => job.finishedAtMs < windowEndMs).length
    },
    entityOne: {
      maxRunning: Math.max(result.maxEntityOneActive, result.sampledMaxEntityOneActive),
      firstStartMs,
      lastFinishMs,
      jobsPerSecond: (options.entityOneJobs * 1_000) / (lastFinishMs - firstStartMs)
    }
  }
}
