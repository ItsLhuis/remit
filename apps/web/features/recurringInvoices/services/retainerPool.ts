import { prorateAmount, toHundredthHours } from "@remit/core"

export type RetainerTerms = {
  includedHours: number
  overageRateCents: number
}

export type RetainerUsage = {
  includedHours: number
  consumedHours: number
  remainingHours: number
  overageHundredthHours: number
  overageCents: number
  exhausted: boolean
}

const SECONDS_PER_HOUR = 3600

// A retainer is a pool of hours sold up front. Hours worked inside the pool are already paid for and
// add nothing to the invoice; hours beyond it bill at `overage_rate_cents`.
//
// The pool is counted in seconds, which is what a time entry stores, so nothing is rounded before
// the overage is known. The overage is then rounded once, to hundredths of an hour. That figure is
// the quantity of the invoice line, which the invoice calculator prices. `overageCents` comes from
// the same figure, so it is the amount of that line. Pricing the seconds instead would give another
// amount than the quantity of the line times its price.
//
// `exhausted` is deliberately `>=` rather than `>`: a pool consumed to exactly zero has none left,
// and the freelancer wants to hear that before the next hour is worked rather than after.
export function calculateRetainerUsage(
  terms: RetainerTerms,
  consumedSeconds: number
): RetainerUsage {
  const poolSeconds = terms.includedHours * SECONDS_PER_HOUR
  const usedSeconds = Math.max(consumedSeconds, 0)
  const overageHundredthHours = toHundredthHours(Math.max(usedSeconds - poolSeconds, 0))

  return {
    includedHours: terms.includedHours,
    consumedHours: usedSeconds / SECONDS_PER_HOUR,
    remainingHours: Math.max(poolSeconds - usedSeconds, 0) / SECONDS_PER_HOUR,
    overageHundredthHours,
    overageCents: prorateAmount(terms.overageRateCents, overageHundredthHours, 100),
    exhausted: usedSeconds >= poolSeconds
  }
}

// Both retainer columns are independently nullable in the schema, and
// `chk_recurring_invoices_retainer` only requires that they are either both null or both
// non-negative — it cannot express "both or neither". Narrowing here is what keeps every caller from
// having to decide what a half-configured retainer means.
export function toRetainerTerms(schedule: {
  includedHours: number | null
  overageRateCents: number | null
}): RetainerTerms | null {
  if (schedule.includedHours === null || schedule.overageRateCents === null) return null

  return { includedHours: schedule.includedHours, overageRateCents: schedule.overageRateCents }
}
