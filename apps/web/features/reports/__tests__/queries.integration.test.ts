import { describe, expect, test } from "vitest"

import { StoredAmountError } from "@/database/storedAmount"

import {
  makeClient,
  makeCreditNote,
  makeExpense,
  makeInvoice,
  makeLineItem,
  makeProject,
  makeSettings,
  makeTaxRate,
  makeTimeEntry
} from "@/tests/factories"

import { getReportsPageData } from "../queries"
import { getCellValue, type ReportCurrencyGroup } from "../services"

function getTotal(group: ReportCurrencyGroup | undefined, index: number): number {
  const cell = group?.totals[index]

  return cell ? getCellValue(cell) : 0
}

function findGroup(
  groups: ReportCurrencyGroup[],
  currency: string
): ReportCurrencyGroup | undefined {
  return groups.find((group) => group.currency === currency)
}

async function makeIssuedInvoice(overrides: Parameters<typeof makeInvoice>[0] = {}) {
  return makeInvoice({
    status: "sent",
    issueDate: new Date("2026-03-15T00:00:00.000Z"),
    ...overrides
  })
}

describe("getReportsPageData: revenue", () => {
  test("nets credit notes out of revenue while leaving the invoiced value intact", async () => {
    const client = await makeClient({ name: "Aurora" })
    const invoice = await makeIssuedInvoice({ clientId: client.id, totalCents: 100_000 })

    await makeCreditNote({ invoiceId: invoice.id, totalCents: 25_000, currency: "EUR" })

    const data = await getReportsPageData({ report: "revenueByClient" })
    const group = findGroup(data.result.groups, "EUR")

    expect(getTotal(group, 1)).toBe(100_000)
    expect(getTotal(group, 2)).toBe(25_000)
    expect(getTotal(group, 3)).toBe(75_000)
  })

  test("fails when what is credited on one invoice is too large to be an amount", async () => {
    const invoice = await makeIssuedInvoice({ totalCents: 100_000 })

    await makeCreditNote({ invoiceId: invoice.id, totalCents: 9_007_199_254_740_991 })
    await makeCreditNote({ invoiceId: invoice.id, totalCents: 1 })

    await expect(getReportsPageData({ report: "revenueByClient" })).rejects.toThrow(
      StoredAmountError
    )
  })

  test("leaves a draft invoice out of the report entirely", async () => {
    await makeInvoice({ status: "draft", totalCents: 100_000 })

    const data = await getReportsPageData({ report: "revenueByClient" })

    expect(data.result.groups).toEqual([])
  })

  test("groups two currencies into two totals rather than adding them", async () => {
    await makeIssuedInvoice({ totalCents: 100_000, currency: "EUR" })
    await makeIssuedInvoice({ totalCents: 40_000, currency: "USD" })

    const data = await getReportsPageData({ report: "revenueByClient" })

    expect(data.result.groups).toHaveLength(2)
    expect(getTotal(findGroup(data.result.groups, "EUR"), 1)).toBe(100_000)
    expect(getTotal(findGroup(data.result.groups, "USD"), 1)).toBe(40_000)
  })

  test("narrows the population to the requested date range", async () => {
    await makeIssuedInvoice({
      totalCents: 100_000,
      issueDate: new Date("2026-03-15T00:00:00.000Z")
    })
    await makeIssuedInvoice({ totalCents: 70_000, issueDate: new Date("2026-05-02T00:00:00.000Z") })

    const data = await getReportsPageData({
      report: "revenueByClient",
      from: "2026-03-01",
      to: "2026-03-31"
    })

    expect(getTotal(findGroup(data.result.groups, "EUR"), 1)).toBe(100_000)
  })

  test("includes an invoice issued on the last day of the range", async () => {
    await makeIssuedInvoice({ totalCents: 55_000, issueDate: new Date("2026-03-31T00:00:00.000Z") })

    const data = await getReportsPageData({
      report: "revenueByClient",
      from: "2026-03-01",
      to: "2026-03-31"
    })

    expect(getTotal(findGroup(data.result.groups, "EUR"), 1)).toBe(55_000)
  })

  test("keeps only the requested client", async () => {
    const wanted = await makeClient({ name: "Aurora" })

    await makeIssuedInvoice({ clientId: wanted.id, totalCents: 100_000 })
    await makeIssuedInvoice({ totalCents: 70_000 })

    const data = await getReportsPageData({ report: "revenueByClient", client: wanted.id })

    expect(data.result.groups[0]?.rows).toHaveLength(1)
    expect(getTotal(findGroup(data.result.groups, "EUR"), 1)).toBe(100_000)
  })

  test("groups and filters by client with or without a project", async () => {
    const client = await makeClient({ name: "Aurora" })
    const project = await makeProject({
      clientId: client.id,
      name: "Rebuild",
      deletedAt: new Date("2026-04-01T00:00:00.000Z")
    })

    await makeIssuedInvoice({ projectId: project.id, totalCents: 60_000 })
    await makeIssuedInvoice({ clientId: client.id, totalCents: 40_000 })
    await makeIssuedInvoice({ totalCents: 70_000 })

    const byClient = await getReportsPageData({ report: "revenueByClient", client: client.id })
    const byProject = await getReportsPageData({ report: "revenueByProject", client: client.id })

    expect(byClient.result.groups[0]?.rows).toEqual([
      expect.objectContaining({ key: client.id, label: "Aurora" })
    ])
    expect(getTotal(findGroup(byClient.result.groups, "EUR"), 1)).toBe(100_000)
    expect(byProject.result.groups[0]?.rows).toHaveLength(2)
    expect(byProject.result.groups[0]?.rows).toContainEqual(
      expect.objectContaining({ key: project.id, label: "Rebuild", sublabel: "Aurora" })
    )
  })

  test("buckets revenue by the month the invoice was issued in", async () => {
    await makeIssuedInvoice({
      totalCents: 100_000,
      issueDate: new Date("2026-01-15T00:00:00.000Z")
    })
    await makeIssuedInvoice({ totalCents: 40_000, issueDate: new Date("2026-03-02T00:00:00.000Z") })

    const data = await getReportsPageData({ report: "revenueByMonth" })

    expect(findGroup(data.result.groups, "EUR")?.rows.map((row) => row.key)).toEqual([
      "2026-01",
      "2026-03"
    ])
  })
})

describe("getReportsPageData: tax summary", () => {
  test("reconciles to the invoice's own tax and total columns to the cent", async () => {
    const standard = await makeTaxRate({ name: "Standard", percentage: "23" })
    const reduced = await makeTaxRate({ name: "Reduced", percentage: "10" })

    const invoice = await makeIssuedInvoice({
      subtotalCents: 150_000,
      taxAmountCents: 28_000,
      totalCents: 178_000
    })

    await makeLineItem({
      invoiceId: invoice.id,
      proposalId: null,
      position: 0,
      taxRateId: standard.id,
      taxPercentageSnapshot: "23",
      subtotalCents: 100_000,
      taxAmountCents: 23_000,
      totalCents: 123_000
    })
    await makeLineItem({
      invoiceId: invoice.id,
      proposalId: null,
      position: 1,
      taxRateId: reduced.id,
      taxPercentageSnapshot: "10",
      subtotalCents: 50_000,
      taxAmountCents: 5_000,
      totalCents: 55_000
    })

    const data = await getReportsPageData({ report: "taxSummary" })
    const group = findGroup(data.result.groups, "EUR")

    expect(getTotal(group, 1)).toBe(invoice.taxAmountCents)
    expect(getTotal(group, 0) + getTotal(group, 1)).toBe(invoice.totalCents)
  })

  test("names a rate with every decimal it has", async () => {
    const taxRate = await makeTaxRate({ name: "Combined", percentage: "9.123456" })
    const invoice = await makeIssuedInvoice()

    await makeLineItem({
      invoiceId: invoice.id,
      taxRateId: taxRate.id,
      taxPercentageSnapshot: "9.123456"
    })

    const data = await getReportsPageData({ report: "taxSummary" })

    expect(findGroup(data.result.groups, "EUR")?.rows).toEqual([
      expect.objectContaining({ label: "Combined", sublabel: "9.123456%" })
    ])
    expect(data.filterOptions.taxRates).toEqual([{ id: taxRate.id, label: "Combined (9.123456%)" }])
  })

  test("names a rate in the number format of the instance", async () => {
    await makeSettings({ defaultLocale: "de-DE" })

    const taxRate = await makeTaxRate({ name: "QST", percentage: "9.975" })
    const invoice = await makeIssuedInvoice()

    await makeLineItem({
      invoiceId: invoice.id,
      taxRateId: taxRate.id,
      taxPercentageSnapshot: "9.975"
    })

    const data = await getReportsPageData({ report: "taxSummary" })

    expect(findGroup(data.result.groups, "EUR")?.rows).toEqual([
      expect.objectContaining({ label: "QST", sublabel: "9,975%" })
    ])
    expect(data.filterOptions.taxRates).toEqual([{ id: taxRate.id, label: "QST (9,975%)" }])
  })

  test("subtracts a credit note's tax from the rate it was raised at", async () => {
    const standard = await makeTaxRate({ name: "Standard", percentage: "23" })
    const invoice = await makeIssuedInvoice({ totalCents: 123_000, taxAmountCents: 23_000 })

    await makeLineItem({
      invoiceId: invoice.id,
      proposalId: null,
      position: 0,
      taxRateId: standard.id,
      taxPercentageSnapshot: "23",
      subtotalCents: 100_000,
      taxAmountCents: 23_000,
      totalCents: 123_000
    })

    const creditNote = await makeCreditNote({
      invoiceId: invoice.id,
      currency: "EUR",
      totalCents: 12_300,
      taxAmountCents: 2_300
    })

    await makeLineItem({
      creditNoteId: creditNote.id,
      proposalId: null,
      position: 0,
      taxRateId: standard.id,
      taxPercentageSnapshot: "23",
      subtotalCents: 10_000,
      taxAmountCents: 2_300,
      totalCents: 12_300
    })

    const group = findGroup(
      (await getReportsPageData({ report: "taxSummary" })).result.groups,
      "EUR"
    )

    expect(getTotal(group, 3)).toBe(2_300)
    expect(getTotal(group, 4)).toBe(20_700)
  })
})

describe("getReportsPageData: time and expenses", () => {
  test("splits a project's hours by whether they are billable", async () => {
    const project = await makeProject({ name: "Rebuild", currency: "EUR" })

    await makeTimeEntry({
      projectId: project.id,
      billable: true,
      durationSeconds: 3600,
      hourlyRateSnapshotCents: 10_000,
      startedAt: new Date("2026-03-10T09:00:00.000Z")
    })
    await makeTimeEntry({
      projectId: project.id,
      billable: false,
      durationSeconds: 1800,
      hourlyRateSnapshotCents: 10_000,
      startedAt: new Date("2026-03-11T09:00:00.000Z")
    })

    const data = await getReportsPageData({ report: "timeByProject" })
    const group = findGroup(data.result.groups, "EUR")

    expect(group?.rows).toHaveLength(2)
    expect(getTotal(group, 1)).toBe(5400)
    expect(getTotal(group, 2)).toBe(15_000)
  })

  // Each entry is worth 77.425, so rounding the entries gives 154.86 where rounding their sum would
  // give 154.85. Floats round each one down.
  test("adds up the value the time list shows for each entry", async () => {
    const project = await makeProject({ currency: "EUR" })

    await makeTimeEntry({
      projectId: project.id,
      durationSeconds: 2934,
      hourlyRateSnapshotCents: 9500
    })
    await makeTimeEntry({
      projectId: project.id,
      durationSeconds: 2934,
      hourlyRateSnapshotCents: 9500
    })

    const data = await getReportsPageData({ report: "timeByProject" })

    expect(getTotal(findGroup(data.result.groups, "EUR"), 2)).toBe(15_486)
  })

  test("reports work worth the largest amounts there are, and totals beyond them", async () => {
    const project = await makeProject({ currency: "EUR" })
    const largestEntry = { projectId: project.id, hourlyRateSnapshotCents: 9_007_199_254_740_991 }
    const largestExpense = {
      amountCents: 8_188_362_958_855_446,
      rebillable: true,
      markupPercentage: "10"
    }

    await makeTimeEntry(largestEntry)
    await makeTimeEntry(largestEntry)
    await makeExpense(largestExpense)
    await makeExpense(largestExpense)

    const time = await getReportsPageData({ report: "timeByProject" })
    const spending = await getReportsPageData({ report: "expensesByCategory" })

    expect(getTotal(findGroup(time.result.groups, "EUR"), 2)).toBe(18_014_398_509_481_982)
    expect(getTotal(findGroup(spending.result.groups, "EUR"), 2)).toBe(18_014_398_509_481_982)
  })

  test("reports time in the currency of its project, not in that of its client", async () => {
    const client = await makeClient({ currency: "USD" })
    const project = await makeProject({ clientId: client.id, currency: "GBP" })

    await makeTimeEntry({
      projectId: project.id,
      durationSeconds: 3600,
      hourlyRateSnapshotCents: 10_000,
      startedAt: new Date("2026-03-10T09:00:00.000Z")
    })

    const data = await getReportsPageData({ report: "timeByProject" })

    expect(data.result.groups.map(({ currency }) => currency)).toEqual(["GBP"])
  })

  test("keeps only the expenses of the requested client, with or without a project", async () => {
    const client = await makeClient({ name: "Aurora" })
    const project = await makeProject({ clientId: client.id })
    const otherProject = await makeProject()

    await makeExpense({ projectId: project.id, amountCents: 10_000 })
    await makeExpense({ clientId: client.id, amountCents: 5_000 })
    await makeExpense({ projectId: otherProject.id, amountCents: 300 })
    await makeExpense({ amountCents: 20 })

    const everyone = await getReportsPageData({ report: "expensesByCategory" })
    const filtered = await getReportsPageData({ report: "expensesByCategory", client: client.id })

    expect(getTotal(findGroup(everyone.result.groups, "EUR"), 1)).toBe(15_320)
    expect(getTotal(findGroup(filtered.result.groups, "EUR"), 1)).toBe(15_000)
  })

  test("totals expenses per category and carries the markup into the rebillable column", async () => {
    await makeExpense({
      category: "travel",
      amountCents: 10_000,
      currency: "EUR",
      rebillable: true,
      markupPercentage: "10",
      spentAt: new Date("2026-03-04T00:00:00.000Z")
    })
    await makeExpense({
      category: "travel",
      amountCents: 5_000,
      currency: "EUR",
      spentAt: new Date("2026-03-05T00:00:00.000Z")
    })

    const data = await getReportsPageData({ report: "expensesByCategory" })
    const group = findGroup(data.result.groups, "EUR")

    expect(group?.rows).toHaveLength(1)
    expect(getTotal(group, 1)).toBe(15_000)
    expect(getTotal(group, 2)).toBe(11_000)
  })
})
