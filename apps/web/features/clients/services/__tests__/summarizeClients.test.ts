import { expect, test } from "vitest"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { summarizeClients, type ClientBalanceRow, type ClientSummaryRow } from "../summarizeClients"

const NOW = new Date("2026-06-08T12:00:00.000Z")

function makeRow(overrides: Partial<ClientSummaryRow> = {}): ClientSummaryRow {
  return {
    id: "client-1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    invoiceCount: 0,
    ...overrides
  }
}

function makeBalance(clientId: string, typed: string, currency: string): ClientBalanceRow {
  return { clientId, currency, outstandingCents: toStoredAmount(typed, currency) }
}

test("counts total clients from the provided rows", () => {
  const clients = [makeRow({ id: "a" }), makeRow({ id: "b" }), makeRow({ id: "c" })]

  const summary = summarizeClients({ clients, balances: [] }, NOW)

  expect(summary.totalClients).toBe(3)
})

test("counts only clients with a positive outstanding balance as owing", () => {
  const clients = [makeRow({ id: "a" }), makeRow({ id: "b" }), makeRow({ id: "c" })]
  const balances = [
    makeBalance("a", "10.00", "EUR"),
    makeBalance("b", "0.00", "EUR"),
    makeBalance("c", "2.50", "EUR")
  ]

  const summary = summarizeClients({ clients, balances }, NOW)

  expect(summary.owingClients).toBe(2)
})

test("counts a client that owes in two currencies once, and totals both", () => {
  const clients = [makeRow({ id: "a", invoiceCount: 2 }), makeRow({ id: "b", invoiceCount: 1 })]
  const balances = [makeBalance("a", "300", "JPY"), makeBalance("a", "500.00", "EUR")]

  const summary = summarizeClients({ clients, balances }, NOW)

  expect(summary).toMatchObject({
    totalClients: 2,
    owingClients: 1,
    healthDistribution: { owing: 1, settled: 1, dormant: 0 },
    outstandingByCurrency: [
      { currency: "EUR", totalCents: toStoredAmount("500.00", "EUR") },
      { currency: "JPY", totalCents: toStoredAmount("300", "JPY") }
    ],
    hasSingleCurrency: false
  })
})

test("counts clients created within the window as new", () => {
  const clients = [
    makeRow({ createdAt: new Date("2026-06-01T00:00:00.000Z") }),
    makeRow({ createdAt: new Date("2026-05-20T00:00:00.000Z") }),
    makeRow({ createdAt: new Date("2026-01-01T00:00:00.000Z") })
  ]

  const summary = summarizeClients({ clients, balances: [] }, NOW)

  expect(summary.newClients).toBe(2)
})

test("aggregates outstanding totals per currency, the largest number first", () => {
  const balances = [
    makeBalance("a", "1.250", "KWD"),
    makeBalance("b", "4.00", "EUR"),
    makeBalance("c", "500", "JPY"),
    makeBalance("d", "1.00", "EUR")
  ]

  const summary = summarizeClients({ clients: [], balances }, NOW)

  expect(summary.outstandingByCurrency).toEqual([
    { currency: "JPY", totalCents: toStoredAmount("500", "JPY") },
    { currency: "EUR", totalCents: toStoredAmount("5.00", "EUR") },
    { currency: "KWD", totalCents: toStoredAmount("1.250", "KWD") }
  ])
  expect(summary.hasSingleCurrency).toBe(false)
})

test("treats a single owing currency as single currency", () => {
  const balances = [makeBalance("a", "10.00", "EUR"), makeBalance("b", "0.00", "USD")]

  const summary = summarizeClients({ clients: [], balances }, NOW)

  expect(summary.hasSingleCurrency).toBe(true)
  expect(summary.outstandingByCurrency).toEqual([
    { currency: "EUR", totalCents: toStoredAmount("10.00", "EUR") }
  ])
})

test("classifies each client into a single health bucket", () => {
  const clients = [
    makeRow({ id: "a", invoiceCount: 2 }),
    makeRow({ id: "b", invoiceCount: 3 }),
    makeRow({ id: "c", invoiceCount: 0 }),
    makeRow({ id: "d", invoiceCount: 1 })
  ]

  const summary = summarizeClients({ clients, balances: [makeBalance("a", "10.00", "EUR")] }, NOW)

  expect(summary.healthDistribution).toEqual({ owing: 1, settled: 2, dormant: 1 })
})

test("builds a six-month acquisition trend with cumulative totals", () => {
  const clients = [
    makeRow({ createdAt: new Date("2026-01-15T00:00:00.000Z") }),
    makeRow({ createdAt: new Date("2026-05-10T00:00:00.000Z") }),
    makeRow({ createdAt: new Date("2026-06-02T00:00:00.000Z") })
  ]

  const summary = summarizeClients({ clients, balances: [] }, NOW)

  expect(summary.acquisitionTrend).toEqual([
    { month: "2026-01", newClients: 1, totalClients: 1 },
    { month: "2026-02", newClients: 0, totalClients: 1 },
    { month: "2026-03", newClients: 0, totalClients: 1 },
    { month: "2026-04", newClients: 0, totalClients: 1 },
    { month: "2026-05", newClients: 1, totalClients: 2 },
    { month: "2026-06", newClients: 1, totalClients: 3 }
  ])
})

test("returns an empty summary when there are no clients", () => {
  const summary = summarizeClients({ clients: [], balances: [] }, NOW)

  expect(summary).toEqual({
    totalClients: 0,
    owingClients: 0,
    newClients: 0,
    outstandingByCurrency: [],
    hasSingleCurrency: true,
    healthDistribution: { owing: 0, settled: 0, dormant: 0 },
    acquisitionTrend: [
      { month: "2026-01", newClients: 0, totalClients: 0 },
      { month: "2026-02", newClients: 0, totalClients: 0 },
      { month: "2026-03", newClients: 0, totalClients: 0 },
      { month: "2026-04", newClients: 0, totalClients: 0 },
      { month: "2026-05", newClients: 0, totalClients: 0 },
      { month: "2026-06", newClients: 0, totalClients: 0 }
    ]
  })
})
