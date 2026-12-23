import { parseAmountToCents } from "@remit/core"

// What a typed amount is stored as. A test that writes an amount this way names no stored integer,
// so it does not depend on the scale `getAmountDigits` gives the currency.
export function toStoredAmount(typed: string, currency: string): number {
  const amount = parseAmountToCents(typed, currency)

  if (amount === null) throw new Error(`toStoredAmount: ${typed} ${currency} cannot be stored`)

  return amount
}
