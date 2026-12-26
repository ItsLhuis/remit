const BILLING_TREND_MONTHS = 6

export type ClientInvoiceTrendRow = {
  createdAt: Date
  currency: string
  totalCents: number
}

export type ClientTrendCountRow = {
  createdAt: Date
}

export type ClientBillingTrendInput = {
  currency: string
  invoices: readonly ClientInvoiceTrendRow[]
  projects: readonly ClientTrendCountRow[]
  recurringInvoices: readonly ClientTrendCountRow[]
}

export type ClientBillingPoint = {
  month: string
  billedCents: number
  invoiceCount: number
  projectCount: number
  recurringCount: number
}

// `billedCents` adds the invoices in the client's currency and no others, because Remit holds no
// exchange rates. A count needs none, so `invoiceCount` has every invoice, as the total beside it.
export function buildClientBillingTrend(
  input: ClientBillingTrendInput,
  now: Date,
  months = BILLING_TREND_MONTHS
): ClientBillingPoint[] {
  const buckets: ClientBillingPoint[] = []

  let year = now.getUTCFullYear()
  let month = now.getUTCMonth()

  for (let index = 0; index < months; index += 1) {
    // `month + 1` is allowed to reach 12: Date.UTC rolls it into January of the next year, which
    // is exactly the half-open bucket end wanted. The backwards step below cannot lean on the same
    // rollover because it must also carry the year, so it decrements explicitly.
    const start = Date.UTC(year, month, 1)
    const end = Date.UTC(year, month + 1, 1)

    let billedCents = 0
    let invoiceCount = 0

    for (const row of input.invoices) {
      const createdAt = row.createdAt.getTime()

      if (createdAt < start || createdAt >= end) continue

      invoiceCount += 1

      if (row.currency === input.currency) billedCents += row.totalCents
    }

    buckets.unshift({
      month: `${year}-${String(month + 1).padStart(2, "0")}`,
      billedCents,
      invoiceCount,
      projectCount: countCreatedInRange(input.projects, start, end),
      recurringCount: countCreatedInRange(input.recurringInvoices, start, end)
    })

    month -= 1

    if (month < 0) {
      month = 11
      year -= 1
    }
  }

  return buckets
}

function countCreatedInRange(
  rows: readonly ClientTrendCountRow[],
  start: number,
  end: number
): number {
  let total = 0

  for (const row of rows) {
    const createdAt = row.createdAt.getTime()

    if (createdAt >= start && createdAt < end) total += 1
  }

  return total
}
