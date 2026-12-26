import { toSafeAmount } from "@remit/core"

// An amount, or a sum of them, that the database holds and a number cannot. It is not an
// `UnsafeAmountError`, because the actions answer that one by asking for a lower price or quantity,
// and here nothing the user typed is wrong: an action has to log this one as a fault.
export class StoredAmountError extends Error {}

// Reads what the driver returns for a `bigint` column or an SQL sum, and throws where `Number` would
// give the nearest amount. The columns call it by themselves (`amountColumn` in
// `schema/helpers.ts`). A sum has no column, so each one names it in `mapWith`.
export function readStoredAmount(value: number | string): number {
  try {
    return toSafeAmount(value)
  } catch (error) {
    throw new StoredAmountError(`Stored amount cannot be read exactly: "${value}"`, {
      cause: error
    })
  }
}
