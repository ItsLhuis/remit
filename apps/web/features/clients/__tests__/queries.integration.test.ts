import { describe, expect, test } from "vitest"

import { makeClient, makeSettings } from "@/tests/factories"

import {
  getClient,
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
    const option = await getClient({ id: client.id })
    const options = await listClientOptions()
    const form = await getClientForEdit({ id: client.id })

    expect(page.clients.map(({ currency }) => currency)).toEqual(["USD"])
    expect(detail?.currency).toBe("USD")
    expect(option).toEqual({ id: client.id, name: "Acme", currency: "USD" })
    expect(options).toEqual([{ id: client.id, name: "Acme", currency: "USD" }])
    expect(form).toMatchObject({ currency: "USD", storedCurrency: null })
  })

  test("is its own when the instance default is another", async () => {
    await makeSettings({ defaultCurrency: "USD" })
    const client = await makeClient({ name: "Acme", currency: "GBP" })

    const option = await getClient({ id: client.id })
    const options = await listClientOptions()
    const form = await getClientForEdit({ id: client.id })

    expect(option?.currency).toBe("GBP")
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
