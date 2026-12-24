import { calculatePercentage, toSafeAmount, zeroIfTooLarge } from "@remit/core"

export type RebillableExpense = {
  amountCents: number
  rebillable: boolean
  markupPercentage: string | null
}

// What the client is charged for an expense, in whole cents. Only the markup is rounded, and once:
// the amount is a whole number of cents already, so rounding their sum would give the same figure.
// A non-rebillable expense contributes nothing: it is the freelancer's own cost, and returning its
// amount here would make every caller re-check the flag before adding it up.
export function calculateRebillableCents(expense: RebillableExpense): number {
  if (!expense.rebillable) return 0

  if (expense.markupPercentage === null) return expense.amountCents

  return toSafeAmount(
    expense.amountCents + calculatePercentage(expense.amountCents, expense.markupPercentage)
  )
}

// The same figure for a list, a total, a report or an export. Billing calls the function above,
// which refuses an amount too large to hold instead of charging nothing for it.
export function calculateDisplayedRebillableCents(expense: RebillableExpense): number {
  return zeroIfTooLarge(() => calculateRebillableCents(expense))
}
