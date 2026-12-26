import { rankCurrencyTotals } from "@remit/core"

import { getClientHealth } from "./clientHealth"

const NEW_CLIENT_WINDOW_DAYS = 30
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000
const ACQUISITION_TREND_MONTHS = 6

export type ClientSummaryRow = {
  id: string
  createdAt: Date
  invoiceCount: number
}

// What one client owes in one currency. A client has a row for each currency it is billed in.
export type ClientBalanceRow = {
  clientId: string
  currency: string
  outstandingCents: number
}

export type ClientsSummaryInput = {
  clients: readonly ClientSummaryRow[]
  balances: readonly ClientBalanceRow[]
}

export type OutstandingByCurrency = {
  currency: string
  totalCents: number
}

export type ClientHealthDistribution = {
  owing: number
  settled: number
  dormant: number
}

export type ClientAcquisitionPoint = {
  month: string
  newClients: number
  totalClients: number
}

export type ClientsSummary = {
  totalClients: number
  owingClients: number
  newClients: number
  outstandingByCurrency: OutstandingByCurrency[]
  hasSingleCurrency: boolean
  healthDistribution: ClientHealthDistribution
  acquisitionTrend: ClientAcquisitionPoint[]
}

// Clients are counted from their own rows and never from the balances, or a client that owes in two
// currencies would count twice.
export function summarizeClients(
  { clients, balances }: ClientsSummaryInput,
  now: Date,
  windowDays = NEW_CLIENT_WINDOW_DAYS
): ClientsSummary {
  const newThreshold = now.getTime() - windowDays * MILLISECONDS_PER_DAY

  const owingClientIds = new Set<string>()
  const outstandingTotals = new Map<string, number>()
  const healthDistribution: ClientHealthDistribution = { owing: 0, settled: 0, dormant: 0 }

  let newClients = 0

  for (const { clientId, currency, outstandingCents } of balances) {
    if (outstandingCents <= 0) continue

    owingClientIds.add(clientId)
    outstandingTotals.set(currency, (outstandingTotals.get(currency) ?? 0) + outstandingCents)
  }

  for (const client of clients) {
    if (client.createdAt.getTime() >= newThreshold) newClients += 1

    const health = getClientHealth({
      isOwing: owingClientIds.has(client.id),
      invoiceCount: client.invoiceCount
    })

    healthDistribution[health] += 1
  }

  const outstandingByCurrency = rankCurrencyTotals(outstandingTotals)

  return {
    totalClients: clients.length,
    owingClients: healthDistribution.owing,
    newClients,
    outstandingByCurrency,
    hasSingleCurrency: outstandingByCurrency.length <= 1,
    healthDistribution,
    acquisitionTrend: buildAcquisitionTrend(clients, now)
  }
}

function buildAcquisitionTrend(
  rows: readonly ClientSummaryRow[],
  now: Date
): ClientAcquisitionPoint[] {
  const buckets: ClientAcquisitionPoint[] = []

  let year = now.getUTCFullYear()
  let month = now.getUTCMonth()

  for (let index = 0; index < ACQUISITION_TREND_MONTHS; index += 1) {
    const start = Date.UTC(year, month, 1)
    const end = Date.UTC(year, month + 1, 1)

    let newClients = 0
    let totalClients = 0

    for (const row of rows) {
      const createdAt = row.createdAt.getTime()

      // `totalClients` is cumulative to the end of the bucket, not the bucket's own count, so the
      // trend line shows the client base growing rather than repeating `newClients`.
      if (createdAt < end) totalClients += 1
      if (createdAt >= start && createdAt < end) newClients += 1
    }

    buckets.unshift({
      month: `${year}-${String(month + 1).padStart(2, "0")}`,
      newClients,
      totalClients
    })

    month -= 1

    if (month < 0) {
      month = 11
      year -= 1
    }
  }

  return buckets
}
