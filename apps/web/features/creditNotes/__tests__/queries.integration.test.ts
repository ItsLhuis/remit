import { expect, test } from "vitest"

import { makeCreditNote, makeInvoice, makeSettings } from "@/tests/factories"
import { toStoredAmount } from "@/tests/support/storedAmount"

test("filters and sorts totals in several currencies by the number a person reads", async () => {
  await makeSettings()

  for (const [typed, currency] of [
    ["500", "JPY"],
    ["400.00", "EUR"],
    ["5.00", "EUR"],
    ["1.250", "KWD"]
  ] as const) {
    const invoice = await makeInvoice({ status: "sent", currency })

    await makeCreditNote({
      invoiceId: invoice.id,
      number: `${typed} ${currency}`,
      currency,
      totalCents: toStoredAmount(typed, currency)
    })
  }

  const { getCreditNotesOverviewPageData } = await import("../queries")

  const filtered = await getCreditNotesOverviewPageData({ total: "100,600" })
  const sorted = await getCreditNotesOverviewPageData({ sort: '[{"id":"total","desc":true}]' })

  expect(filtered.rowCount).toBe(2)
  expect(filtered.creditNotes.map((creditNote) => creditNote.number).toSorted()).toEqual([
    "400.00 EUR",
    "500 JPY"
  ])
  expect(sorted.creditNotes.map((creditNote) => creditNote.number)).toEqual([
    "500 JPY",
    "400.00 EUR",
    "5.00 EUR",
    "1.250 KWD"
  ])
})
