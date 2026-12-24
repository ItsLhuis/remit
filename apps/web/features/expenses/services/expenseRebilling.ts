import { calculatePercentage, toSafeAmount } from "@remit/core"

export type RebillableExpense = {
  amountCents: number
  rebillable: boolean
  markupPercentage: string | null
}

// What the client is charged for an expense, in whole cents. Only the markup is rounded, and once:
// the amount is a whole number of cents already, so rounding their sum would give the same figure.
// A non-rebillable expense contributes nothing: it is the freelancer's own cost, and returning its
// amount here would make every caller re-check the flag before adding it up.
//
// Throws `UnsafeAmountError` for an amount too large to hold. The writes in `mutations.ts` call
// this before they store an expense, so no stored one makes a reader throw.
export function calculateRebillableCents(expense: RebillableExpense): number {
  if (!expense.rebillable) return 0

  if (expense.markupPercentage === null) return toSafeAmount(expense.amountCents)

  return toSafeAmount(
    expense.amountCents + calculatePercentage(expense.amountCents, expense.markupPercentage)
  )
}
