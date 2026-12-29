import { describe, expect, test } from "vitest"

import {
  makeClient,
  makeCreditNote,
  makeInvoice,
  makeProject,
  makeSettings
} from "@/tests/factories"
import { toStoredAmount } from "@/tests/support/storedAmount"

async function makeClientFixture() {
  await makeSettings()

  const alder = await makeClient({ name: "Alder" })
  const birch = await makeClient({ name: "Birch" })
  const alderProject = await makeProject({
    clientId: alder.id,
    name: "Zenith",
    deletedAt: new Date("2026-07-01T00:00:00.000Z")
  })
  const alderInvoice = await makeInvoice({ projectId: alderProject.id, status: "sent" })
  const alderDirectInvoice = await makeInvoice({ clientId: alder.id, status: "sent" })
  const birchInvoice = await makeInvoice({ clientId: birch.id, status: "sent" })

  const underProject = await makeCreditNote({
    invoiceId: alderInvoice.id,
    number: "CN-PROJECT",
    createdAt: new Date("2026-08-02T00:00:00.000Z")
  })
  await makeCreditNote({
    invoiceId: alderDirectInvoice.id,
    number: "CN-DIRECT",
    createdAt: new Date("2026-08-01T00:00:00.000Z")
  })
  await makeCreditNote({ invoiceId: birchInvoice.id, number: "CN-OTHER" })

  return { alder, birch, alderInvoice, underProject }
}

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

describe("the client of a credit note", () => {
  test("names the client of an invoice raised under a project on every surface", async () => {
    const { alder, alderInvoice, underProject } = await makeClientFixture()

    const { getCreditNoteDetail, getCreditNoteEditorData, getCreditNotesOverviewPageData } =
      await import("../queries")
    const { buildCreditNotePdfDocument } = await import("../pdfDocument")

    const detail = await getCreditNoteDetail({ id: underProject.id })
    const editor = await getCreditNoteEditorData({ invoiceId: alderInvoice.id })
    const overview = await getCreditNotesOverviewPageData({ search: "CN-PROJECT" })
    const pdf = await buildCreditNotePdfDocument(underProject.id)

    expect(detail).toMatchObject({ clientId: alder.id, clientName: "Alder" })
    expect(editor?.clientName).toBe("Alder")
    expect(overview.creditNotes).toEqual([
      expect.objectContaining({ clientId: alder.id, clientName: "Alder" })
    ])
    expect(pdf?.html).toContain("Alder")
  })

  test("narrows and searches by client with or without a project", async () => {
    const { alder } = await makeClientFixture()

    const { getCreditNotesOverviewPageData } = await import("../queries")

    const filtered = await getCreditNotesOverviewPageData({ client: alder.id })
    const found = await getCreditNotesOverviewPageData({ search: "alder" })

    for (const data of [filtered, found]) {
      expect(data.creditNotes.map((creditNote) => creditNote.number).toSorted()).toEqual([
        "CN-DIRECT",
        "CN-PROJECT"
      ])
      expect(data.rowCount).toBe(2)
    }
  })

  test("sorts by the client's name with or without a project", async () => {
    await makeClientFixture()

    const { getCreditNotesOverviewPageData } = await import("../queries")

    const ascending = await getCreditNotesOverviewPageData({
      sort: '[{"id":"client","desc":false}]'
    })
    const descending = await getCreditNotesOverviewPageData({
      sort: '[{"id":"client","desc":true}]'
    })

    expect(ascending.creditNotes.map((creditNote) => creditNote.number)).toEqual([
      "CN-PROJECT",
      "CN-DIRECT",
      "CN-OTHER"
    ])
    expect(descending.creditNotes.map((creditNote) => creditNote.number)).toEqual([
      "CN-OTHER",
      "CN-PROJECT",
      "CN-DIRECT"
    ])
  })

  test("offers each client of a credited invoice once, by name, as a filter option", async () => {
    const { alder, birch } = await makeClientFixture()

    const { getCreditNotesOverviewPageData } = await import("../queries")

    const data = await getCreditNotesOverviewPageData({})

    expect(data.filterOptions.clients).toEqual([
      { id: alder.id, name: "Alder" },
      { id: birch.id, name: "Birch" }
    ])
  })
})
