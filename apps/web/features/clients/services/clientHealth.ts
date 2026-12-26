export type ClientHealth = "owing" | "settled" | "dormant"

// `isOwing` counts what the client owes in every currency, so it can be true beside a balance of
// zero, which is only what it owes in its own.
export type ClientHealthInput = {
  isOwing: boolean
  invoiceCount: number
}

export function getClientHealth({ isOwing, invoiceCount }: ClientHealthInput): ClientHealth {
  if (isOwing) return "owing"

  if (invoiceCount > 0) return "settled"

  return "dormant"
}
