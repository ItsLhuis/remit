import { rescaleAmount } from "@remit/core"

export type HourlyRateSource = "entry" | "task" | "project" | "client" | "settings" | "none"

export type HourlyRateSources = {
  // The currency of the project, which the rates of the entry, the task and the project are in.
  currency: string
  entry: { hourlyRateOverrideCents: number | null } | null
  task: { hourlyRateCents: number | null } | null
  project: { hourlyRateCents: number | null } | null
  client: { defaultHourlyRateCents: number | null; currency: string } | null
  settings: { defaultHourlyRateCents: number | null; currency: string } | null
}

export type ResolvedHourlyRate = {
  outcome: "resolved"
  rateCents: number
  source: HourlyRateSource
}

export type HourlyRateResolution =
  ResolvedHourlyRate | { outcome: "inconvertible"; source: HourlyRateSource }

// The ladder tests for "a rate was set", never for "a rate is non-zero". Zero is a rate a
// freelancer genuinely agrees to — a pro-bono client, a written-off task — so a zero at any rung
// stops the fallthrough and wins exactly as a non-zero one does. Treating it as absent would
// silently re-price that work at a rung further down.
//
// A rate from another currency keeps its number: 50.00 EUR an hour is 50 JPY an hour. Skipping the
// rung instead would log the time at zero for whoever has a client in another currency than their
// project. Only the rate that wins is converted, so one that would not convert refuses nothing
// while a rate above it is set.
//
// `"none"` with 0 cents is the honest answer for an instance that has configured no rate anywhere.
// It is never a default rate in disguise: the caller snapshots what it gets, and no rate is
// invented here or at any call site.
export function resolveHourlyRate({
  currency,
  entry,
  task,
  project,
  client,
  settings
}: HourlyRateSources): HourlyRateResolution {
  const ladder: Array<
    [source: HourlyRateSource, rateCents: number | null | undefined, from?: string]
  > = [
    ["entry", entry?.hourlyRateOverrideCents],
    ["task", task?.hourlyRateCents],
    ["project", project?.hourlyRateCents],
    ["client", client?.defaultHourlyRateCents, client?.currency],
    ["settings", settings?.defaultHourlyRateCents, settings?.currency]
  ]

  for (const [source, rateCents, from = currency] of ladder) {
    if (rateCents === null || rateCents === undefined) continue

    const converted = rescaleAmount(rateCents, { from, to: currency })

    return converted === null
      ? { outcome: "inconvertible", source }
      : { outcome: "resolved", rateCents: converted, source }
  }

  return { outcome: "resolved", rateCents: 0, source: "none" }
}
