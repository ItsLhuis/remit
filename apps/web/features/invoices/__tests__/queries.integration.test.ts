import { expect, test } from "vitest"

import { StoredAmountError } from "@/database/storedAmount"

import {
  makeClient,
  makeCreditNote,
  makeInvoice,
  makeProject,
  makeSettings
} from "@/tests/factories"

import { getInvoiceOverviewPageData } from "../overviewQueries"
import { getInvoiceDetail, getInvoicesPageData } from "../queries"

test("shows a project's invoices in the project's currency when its client is in another", async () => {
  await makeSettings({ defaultCurrency: "EUR" })
  const client = await makeClient({ currency: "USD" })
  const project = await makeProject({ clientId: client.id, currency: "GBP" })
  await makeInvoice({ projectId: project.id, currency: "GBP" })

  const page = await getInvoicesPageData({ projectId: project.id })

  expect(page?.currency).toBe("GBP")
  expect(page?.invoices.map(({ currency }) => currency)).toEqual(["GBP"])
})

// What is still owed follows from it, so the nearest number could show a wrong balance.
test("fails when what is credited on one invoice is too large to be an amount", async () => {
  await makeSettings()
  const project = await makeProject()
  const invoice = await makeInvoice({ projectId: project.id, status: "sent", totalCents: 100_000 })

  await makeCreditNote({ invoiceId: invoice.id, totalCents: 9_007_199_254_740_991 })
  await makeCreditNote({ invoiceId: invoice.id, totalCents: 1 })

  await expect(getInvoiceDetail({ id: invoice.id })).rejects.toThrow(StoredAmountError)
  await expect(getInvoicesPageData({ projectId: project.id })).rejects.toThrow(StoredAmountError)
  await expect(getInvoiceOverviewPageData({})).rejects.toThrow(StoredAmountError)
})
