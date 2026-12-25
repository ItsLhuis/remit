import { rescaleAmount, UnsafeAmountError } from "@remit/core"

// Null is an amount that is not set, and `undefined` one whose number the other currency cannot
// hold, because it has too many decimals or would be outside the safe integer range.
export function rescaleStoredAmount(
  amount: number | null,
  conversion: { from: string; to: string }
): number | null | undefined {
  if (amount === null) return null

  try {
    return rescaleAmount(amount, conversion) ?? undefined
  } catch (error) {
    if (error instanceof UnsafeAmountError) return undefined

    throw error
  }
}
