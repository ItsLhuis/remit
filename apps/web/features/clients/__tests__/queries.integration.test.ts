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
})
