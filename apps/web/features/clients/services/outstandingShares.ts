import { approximateMajorUnits } from "@remit/core"

import { type OutstandingByCurrency } from "./summarizeClients"

// How long the segment of each currency is in the ribbon of the summary band, in percent of all of
// it. Adding up currencies is meaningless as money, so the sum serves only as the denominator here:
// the ribbon is hidden from assistive technology, and beside it each currency has its own amount.
export function getOutstandingShares(totals: readonly OutstandingByCurrency[]): number[] {
  const amounts = totals.map(({ totalCents, currency }) =>
    approximateMajorUnits(totalCents, currency)
  )
  const sum = amounts.reduce((total, amount) => total + amount, 0)

  return amounts.map((amount) => (sum > 0 ? (amount / sum) * 100 : 0))
}
