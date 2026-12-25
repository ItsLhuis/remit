import { rescaleStoredAmount } from "@/features/projects/services"

export type DefaultAmounts = {
  defaultHourlyRateCents: number | null
  lateFeeAmountCents: number | null
  lateFeeMaxCents: number | null
}

// A client with no currency of its own.
export type FollowingClient = {
  id: string
  name: string
  defaultHourlyRateCents: number | null
  deletedAt: Date | null
}

export type ClientRateMove = { id: string; defaultHourlyRateCents: number }

export type InconvertibleDefault =
  { kind: keyof DefaultAmounts } | { kind: "clientRate"; client: string; inTrash: boolean }

export type DefaultCurrencyPlan =
  | {
      outcome: "convertible"
      amounts: DefaultAmounts
      changedFields: (keyof DefaultAmounts)[]
      clientRates: ClientRateMove[]
    }
  | { outcome: "inconvertible"; amount: InconvertibleDefault }

const AMOUNTS = ["defaultHourlyRateCents", "lateFeeAmountCents", "lateFeeMaxCents"] as const

// What the amounts become that are in the default currency without naming it. Each keeps the number
// that was typed, and one that the new currency cannot hold refuses the whole change. `clientRates`
// has only the clients whose stored rate changes, as between currencies of one scale none does.
export function planDefaultCurrencyChange(
  settings: DefaultAmounts,
  clients: FollowingClient[],
  conversion: { from: string; to: string }
): DefaultCurrencyPlan {
  const amounts: DefaultAmounts = {
    defaultHourlyRateCents: null,
    lateFeeAmountCents: null,
    lateFeeMaxCents: null
  }

  for (const kind of AMOUNTS) {
    const rescaled = rescaleStoredAmount(settings[kind], conversion)

    if (rescaled === undefined) return { outcome: "inconvertible", amount: { kind } }

    amounts[kind] = rescaled
  }

  const clientRates: ClientRateMove[] = []

  for (const client of clients) {
    const rescaled = rescaleStoredAmount(client.defaultHourlyRateCents, conversion)

    if (rescaled === undefined) {
      return {
        outcome: "inconvertible",
        amount: { kind: "clientRate", client: client.name, inTrash: client.deletedAt !== null }
      }
    }

    if (rescaled !== null && rescaled !== client.defaultHourlyRateCents) {
      clientRates.push({ id: client.id, defaultHourlyRateCents: rescaled })
    }
  }

  return {
    outcome: "convertible",
    amounts,
    changedFields: AMOUNTS.filter((kind) => amounts[kind] !== settings[kind]),
    clientRates
  }
}
