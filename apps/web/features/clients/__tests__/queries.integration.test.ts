import { eq } from "drizzle-orm"

import { describe, expect, test } from "vitest"

import { clients } from "@/database/schema"

import { makeClient, makeInvoice, makeSettings } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

import {
  getClientDetail,
  getClientForEdit,
  getClientsPageData,
  listClientOptions
} from "../queries"

describe("the currency of a client", () => {
  test("is the instance default when the client has none", async () => {
    await makeSettings({ defaultCurrency: "USD" })
    const client = await makeClient({ name: "Acme", currency: null })

    const page = await getClientsPageData({})
    const detail = await getClientDetail({ id: client.id })
    const options = await listClientOptions()
    const form = await getClientForEdit({ id: client.id })

    expect(page.clients.map(({ currency }) => currency)).toEqual(["USD"])
    expect(detail?.currency).toBe("USD")
    expect(options).toEqual([{ id: client.id, name: "Acme", currency: "USD" }])
    expect(form).toMatchObject({ currency: "USD", storedCurrency: null })
  })

  test("is its own when the instance default is another", async () => {
    await makeSettings({ defaultCurrency: "USD" })
    const client = await makeClient({ name: "Acme", currency: "GBP" })

    const options = await listClientOptions()
    const form = await getClientForEdit({ id: client.id })

    expect(options.map(({ currency }) => currency)).toEqual(["GBP"])
    expect(form).toMatchObject({ currency: "GBP", storedCurrency: "GBP" })
  })

  test("is the one the list offers, filters and sorts by when the client has none", async () => {
    await makeSettings({ defaultCurrency: "USD" })
    await makeClient({ name: "Default", currency: null })
    await makeClient({ name: "Dollar", currency: "USD" })
    await makeClient({ name: "Rand", currency: "ZAR" })
    await makeClient({ name: "Pound", currency: "GBP" })

    const filtered = await getClientsPageData({ currency: "USD" })
    const sorted = await getClientsPageData({ sort: '[{"id":"currency","desc":true}]' })

    expect(filtered.filterOptions.currencies).toEqual(["GBP", "USD", "ZAR"])
    expect(filtered.clients.map(({ name }) => name)).toEqual(["Default", "Dollar"])
    expect(filtered.rowCount).toBe(2)
    expect(sorted.clients.map(({ currency }) => currency)).toEqual(["ZAR", "USD", "USD", "GBP"])
  })

  test("is offered as a filter when no client has one of its own", async () => {
    await makeSettings({ defaultCurrency: "USD" })
    await makeClient({ currency: null })

    const page = await getClientsPageData({})

    expect(page.filterOptions.currencies).toEqual(["USD"])
  })
})

type TypedAmount = [typed: string, currency: string]

// An invoice for each amount, all of them unpaid.
async function makeOwingClient(
  { name, currency }: { name: string; currency: string | null },
  ...owed: TypedAmount[]
) {
  const client = await makeClient({ name, currency })

  for (const [typed, invoiceCurrency] of owed) {
    await makeInvoice({
      clientId: client.id,
      status: "sent",
      currency: invoiceCurrency,
      totalCents: toStoredAmount(typed, invoiceCurrency)
    })
  }

  return client
}

describe("the balance of a client that is billed in several currencies", () => {
  test("is what it owes in its own currency, and the summary lists the rest", async () => {
    await makeSettings({ defaultCurrency: "EUR" })
    const client = await makeOwingClient(
      { name: "Kumo", currency: "JPY" },
      ["500.00", "EUR"],
      ["300", "JPY"]
    )

    const page = await getClientsPageData({})
    const owing = await getClientsPageData({ health: "owing" })
    const detail = await getClientDetail({ id: client.id })
    const balance = {
      currency: "JPY",
      outstandingBalanceCents: toStoredAmount("300", "JPY"),
      health: "owing"
    }

    expect(page.clients).toEqual([expect.objectContaining({ ...balance, invoiceCount: 2 })])
    expect(page.rowCount).toBe(1)
    expect(owing.clients.map(({ name }) => name)).toEqual(["Kumo"])
    expect(owing.rowCount).toBe(1)
    expect(detail).toMatchObject(balance)
    expect(page.summary).toMatchObject({
      totalClients: 1,
      owingClients: 1,
      healthDistribution: { owing: 1, settled: 0, dormant: 0 },
      outstandingByCurrency: [
        { currency: "EUR", totalCents: toStoredAmount("500.00", "EUR") },
        { currency: "JPY", totalCents: toStoredAmount("300", "JPY") }
      ],
      hasSingleCurrency: false
    })
  })

  test("is zero for a client that owes only in another currency, which still reads as owing", async () => {
    await makeSettings({ defaultCurrency: "EUR" })
    const client = await makeOwingClient({ name: "Kumo", currency: "JPY" }, ["500.00", "EUR"])

    const owing = await getClientsPageData({ health: "owing" })
    const settled = await getClientsPageData({ health: "settled" })
    const dormant = await getClientsPageData({ health: "dormant" })
    const detail = await getClientDetail({ id: client.id })
    const balance = { currency: "JPY", outstandingBalanceCents: 0, health: "owing" }

    expect(owing.clients).toEqual([expect.objectContaining(balance)])
    expect(settled.rowCount).toBe(0)
    expect(dormant.rowCount).toBe(0)
    expect(detail).toMatchObject(balance)
    expect(owing.summary).toMatchObject({
      owingClients: 1,
      healthDistribution: { owing: 1, settled: 0, dormant: 0 }
    })
  })

  test("is in the default currency for a client that has none", async () => {
    await makeSettings({ defaultCurrency: "JPY" })
    const client = await makeOwingClient(
      { name: "Default", currency: null },
      ["500.00", "EUR"],
      ["300", "JPY"]
    )

    const page = await getClientsPageData({})
    const detail = await getClientDetail({ id: client.id })
    const balance = { currency: "JPY", outstandingBalanceCents: toStoredAmount("300", "JPY") }

    expect(page.clients).toEqual([expect.objectContaining(balance)])
    expect(detail).toMatchObject(balance)
  })

  test("leaves out a deleted client's balances from the summary", async () => {
    await makeSettings()
    const client = await makeOwingClient({ name: "Gone", currency: "JPY" }, ["500.00", "EUR"])

    await database.update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, client.id))

    const page = await getClientsPageData({})

    expect(page.summary).toMatchObject({
      totalClients: 0,
      owingClients: 0,
      outstandingByCurrency: []
    })
  })

  test("puts each client on one page of the list", async () => {
    await makeSettings()

    for (const name of ["Acme", "Kumo"]) {
      await makeOwingClient({ name, currency: "JPY" }, ["500.00", "EUR"], ["300", "JPY"])
    }

    const first = await getClientsPageData({ perPage: "1" })
    const second = await getClientsPageData({ perPage: "1", page: "2" })

    expect(first.clients.map(({ name }) => name)).toEqual(["Acme"])
    expect(second.clients.map(({ name }) => name)).toEqual(["Kumo"])
    expect([first.rowCount, second.rowCount]).toEqual([2, 2])
  })

  test("adds only the client's currency to the amount billed each month", async () => {
    await makeSettings()
    const client = await makeOwingClient(
      { name: "Kumo", currency: "JPY" },
      ["500.00", "EUR"],
      ["300", "JPY"]
    )

    const detail = await getClientDetail({ id: client.id })

    expect(detail?.billingTrend.at(-1)).toMatchObject({
      billedCents: toStoredAmount("300", "JPY"),
      invoiceCount: 2
    })
  })
})

test("reads as settled, and not as owing, a client whose one invoice is paid in full", async () => {
  await makeSettings()
  const client = await makeClient({ name: "Acme", currency: "EUR" })

  await makeInvoice({
    clientId: client.id,
    status: "paid",
    currency: "EUR",
    totalCents: toStoredAmount("100.00", "EUR"),
    amountPaidCents: toStoredAmount("100.00", "EUR")
  })

  const page = await getClientsPageData({})
  const settled = await getClientsPageData({ health: "settled" })
  const owing = await getClientsPageData({ health: "owing" })

  expect(page.clients.map(({ health }) => health)).toEqual(["settled"])
  expect(settled.clients.map(({ name }) => name)).toEqual(["Acme"])
  expect(owing.rowCount).toBe(0)
})

// The two invoices are each an amount that can be saved. What they add up to is only shown.
test("shows a balance too large to be an amount as the nearest number", async () => {
  await makeSettings()
  const client = await makeOwingClient(
    { name: "Acme", currency: "EUR" },
    ["90071992547409.91", "EUR"],
    ["90071992547409.91", "EUR"]
  )

  const page = await getClientsPageData({ health: "owing" })
  const detail = await getClientDetail({ id: client.id })
  const balance = { outstandingBalanceCents: 18_014_398_509_481_982, health: "owing" }

  expect(page.clients).toEqual([expect.objectContaining(balance)])
  expect(page.summary.outstandingByCurrency).toEqual([
    { currency: "EUR", totalCents: 18_014_398_509_481_982 }
  ])
  expect(detail).toMatchObject(balance)
})

test("filters and sorts balances in several currencies by the number a person reads", async () => {
  await makeSettings({ defaultCurrency: "JPY" })

  await makeOwingClient({ name: "500 JPY", currency: null }, ["500", "JPY"], ["5.00", "EUR"])
  await makeOwingClient({ name: "400.00 EUR", currency: "EUR" }, ["400.00", "EUR"])
  await makeOwingClient({ name: "5.00 EUR", currency: "EUR" }, ["5.00", "EUR"], ["500", "JPY"])
  await makeOwingClient({ name: "1.250 KWD", currency: "KWD" }, ["1.250", "KWD"])

  const filtered = await getClientsPageData({ outstanding: "100,600" })
  const sorted = await getClientsPageData({ sort: '[{"id":"outstanding","desc":true}]' })

  expect(filtered.clients.map(({ name }) => name)).toEqual(["400.00 EUR", "500 JPY"])
  expect(filtered.rowCount).toBe(2)
  expect(sorted.clients.map(({ name }) => name)).toEqual([
    "500 JPY",
    "400.00 EUR",
    "5.00 EUR",
    "1.250 KWD"
  ])
})
