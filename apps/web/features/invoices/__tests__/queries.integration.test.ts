import { expect, test } from "vitest"

import { makeClient, makeInvoice, makeProject, makeSettings } from "@/tests/factories"

import { getInvoicesPageData } from "../queries"

test("shows a project's invoices in the project's currency when its client is in another", async () => {
  await makeSettings({ defaultCurrency: "EUR" })
  const client = await makeClient({ currency: "USD" })
  const project = await makeProject({ clientId: client.id, currency: "GBP" })
  await makeInvoice({ projectId: project.id, currency: "GBP" })

  const page = await getInvoicesPageData({ projectId: project.id })

  expect(page?.currency).toBe("GBP")
  expect(page?.invoices.map(({ currency }) => currency)).toEqual(["GBP"])
})
