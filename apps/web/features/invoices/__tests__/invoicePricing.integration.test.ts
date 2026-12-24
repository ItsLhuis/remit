import { asc, eq, type SQL } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { expenses, invoices, lineItems, proposals, settings, timeEntries } from "@/database/schema"

import {
  makeExpense,
  makeInvoice,
  makeLineItem,
  makeProject,
  makeSettings,
  makeTaxRate,
  makeTimeEntry,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn()
}))

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn()
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: mocks.getSession
    }
  }
}))

vi.mock("@/lib/auth/session", () => ({
  getCurrentRole: mocks.getCurrentRole
}))

vi.mock("@/lib/events", () => ({
  emit: vi.fn()
}))

vi.mock("@/lib/jobs", () => ({
  enqueueJob: vi.fn()
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000c12"
const ownerEmail = "owner-invoice-pricing@example.com"

const TOO_LARGE = "The amounts on this invoice are too large. Lower a quantity or a price"

function makeLineItemInput(overrides?: Record<string, unknown>) {
  return {
    description: "Implementation sprint",
    unit: "day",
    quantity: "1",
    unitPrice: "100.00",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    taxRateId: "",
    ...overrides
  }
}

function makeInvoiceInput(overrides?: Record<string, unknown>) {
  return {
    currency: "EUR",
    templateId: "",
    issueDate: "",
    dueDate: "",
    notes: "",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    lineItems: [makeLineItemInput()],
    ...overrides
  }
}

type ProposalPricing = {
  currency: string
  discount: Record<string, unknown>
  lineItems: ReturnType<typeof makeLineItemInput>[]
}

// Written through the proposal's own action, so its amounts come from the proposal calculator and
// the invoice's from the invoice one.
async function invoiceNewProposal({ currency, discount, lineItems: typed }: ProposalPricing) {
  const { createProposal } = await import("@/features/proposals/server")
  const { createInvoiceFromProposal } = await import("../conversion")

  const project = await makeProject()

  const created = await createProposal({
    projectId: project.id,
    clientId: "",
    currency,
    templateId: "",
    validUntil: "",
    notes: "",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    lineItems: typed,
    ...discount
  })

  if ("error" in created) throw new Error(created.error)

  const [proposal] = await database
    .update(proposals)
    .set({
      status: "accepted",
      issuedAt: new Date("2026-07-01T00:00:00.000Z"),
      respondedAt: new Date("2026-07-05T00:00:00.000Z"),
      respondedIp: "203.0.113.10"
    })
    .returning()

  if (!proposal) throw new Error("invoiceNewProposal: no proposal stored")

  const converted = await createInvoiceFromProposal({ proposalId: proposal.id })

  if ("error" in converted) throw new Error(converted.error)

  const [invoice] = await database.select().from(invoices)

  if (!invoice) throw new Error("invoiceNewProposal: no invoice stored")

  return {
    proposal: {
      ...toTotals(proposal),
      lines: await listLineTotals(eq(lineItems.proposalId, proposal.id))
    },
    invoice: {
      ...toTotals(invoice),
      lines: await listLineTotals(eq(lineItems.invoiceId, invoice.id))
    }
  }
}

function toTotals(document: typeof invoices.$inferSelect | typeof proposals.$inferSelect) {
  return {
    subtotalCents: document.subtotalCents,
    discountAmountTotalCents: document.discountAmountTotalCents,
    taxAmountCents: document.taxAmountCents,
    totalCents: document.totalCents
  }
}

async function listLineTotals(parent: SQL) {
  return database
    .select({
      subtotalCents: lineItems.subtotalCents,
      taxAmountCents: lineItems.taxAmountCents,
      totalCents: lineItems.totalCents
    })
    .from(lineItems)
    .where(parent)
    .orderBy(asc(lineItems.position))
}

describe("the amounts of an invoice", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings({ nextInvoiceNumber: 1 })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: "session-invoice-pricing-owner" },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  // 0.29 × 0.50 is 0.145, one cent less as floats.
  test("stores the cent that floats lose", async () => {
    const { createInvoice } = await import("../mutations")

    const project = await makeProject()

    await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({
        lineItems: [makeLineItemInput({ quantity: "0.29", unitPrice: "0.50" })]
      })
    })

    const [stored] = await database.select().from(invoices)
    const [line] = await database.select().from(lineItems)

    expect(stored?.totalCents).toBe(15)
    expect(line).toMatchObject({ quantity: "0.290000", unitPriceCents: 50, totalCents: 15 })
  })

  test("gives the edit form the numbers that were typed, without trailing zeros", async () => {
    const { createInvoice } = await import("../mutations")

    const project = await makeProject()

    const result = await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({
        discountKind: "percentage",
        discountPercentage: "10.00",
        lineItems: [
          makeLineItemInput({
            quantity: "1.50",
            discountKind: "percentage",
            discountPercentage: "7.5"
          })
        ]
      })
    })

    expect(result).toEqual({
      data: {
        invoice: expect.objectContaining({
          discountPercentage: "10",
          lineItems: [
            expect.objectContaining({
              quantity: "1.5",
              unitPrice: "100.00",
              discountPercentage: "7.5"
            })
          ]
        })
      }
    })
  })

  test.each([
    { currency: "JPY", unitPrice: "500", total: "1500" },
    { currency: "KWD", unitPrice: "1.25", total: "3.750" }
  ])("prices three units at $unitPrice $currency", async ({ currency, unitPrice, total }) => {
    const { createInvoice } = await import("../mutations")

    const project = await makeProject()

    await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({
        currency,
        lineItems: [makeLineItemInput({ quantity: "3", unitPrice })]
      })
    })

    const [stored] = await database.select().from(invoices)

    expect(stored?.totalCents).toBe(toStoredAmount(total, currency))
  })

  test.each([
    { part: "a line", lineItem: { quantity: "99999999.99", unitPrice: "90071992547409.91" } },
    { part: "a unit price", lineItem: { unitPrice: "99999999999999999999" } },
    { part: "a unit price of 400 digits", lineItem: { unitPrice: "9".repeat(400) } }
  ])("refuses a new invoice when $part is too large to hold", async ({ lineItem }) => {
    const { createInvoice } = await import("../mutations")

    const project = await makeProject()

    const result = await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({ lineItems: [makeLineItemInput(lineItem)] })
    })
    const [settingsRow] = await database.select().from(settings)

    expect(result).toEqual({ error: TOO_LARGE })
    expect(await database.select().from(invoices)).toEqual([])
    expect(settingsRow?.nextInvoiceNumber).toBe(1)
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("refuses an edit whose sum is too large to hold and keeps the draft", async () => {
    const { updateInvoice } = await import("../mutations")

    const invoice = await makeInvoice({ status: "draft" })

    const result = await updateInvoice({
      id: invoice.id,
      ...makeInvoiceInput({
        lineItems: [
          makeLineItemInput({ unitPrice: "90071992547409.91" }),
          makeLineItemInput({ unitPrice: "0.01" })
        ]
      })
    })
    const [stored] = await database.select().from(invoices)

    expect(result).toEqual({ error: TOO_LARGE })
    expect(stored).toEqual(invoice)
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // Worth 77.43 to the second, but the client reads 0.82 hours at 95.00 and has to arrive at the
  // total of the line.
  test("bills time in hundredths of an hour", async () => {
    const { convertBillableWork } = await import("../billing")

    const project = await makeProject({ currency: "EUR" })
    const entry = await makeTimeEntry({
      projectId: project.id,
      durationSeconds: 2934,
      hourlyRateSnapshotCents: 9500
    })

    await convertBillableWork({
      timeEntryIds: [entry.id],
      expenseIds: [],
      grouping: "entry",
      targetInvoiceId: null
    })

    const [line] = await database.select().from(lineItems)

    expect(line).toMatchObject({ quantity: "0.820000", unitPriceCents: 9500, totalCents: 7790 })
  })

  test("refuses entries that are too large to hold on one line and bills neither", async () => {
    const { convertBillableWork } = await import("../billing")

    const project = await makeProject({ currency: "EUR" })
    const largest = { projectId: project.id, hourlyRateSnapshotCents: 9_007_199_254_740_991 }
    const entries = [await makeTimeEntry(largest), await makeTimeEntry(largest)]

    const result = await convertBillableWork({
      timeEntryIds: entries.map((entry) => entry.id),
      expenseIds: [],
      grouping: "project",
      targetInvoiceId: null
    })
    const stored = await database.select().from(timeEntries)

    expect(result).toEqual({ error: TOO_LARGE })
    expect(await database.select().from(invoices)).toEqual([])
    expect(stored.map((entry) => entry.invoicedInId)).toEqual([null, null])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // 3,618 seconds are 1.005 hours, which are billed as 1.01. The entry is worth
  // 90,071,992,547,409.91 to the second.
  test("refuses an entry that only its rounded hours make too large to hold", async () => {
    const { convertBillableWork } = await import("../billing")

    const project = await makeProject({ currency: "EUR" })
    const entry = await makeTimeEntry({
      projectId: project.id,
      durationSeconds: 3618,
      hourlyRateSnapshotCents: 8_962_387_318_150_240
    })

    const result = await convertBillableWork({
      timeEntryIds: [entry.id],
      expenseIds: [],
      grouping: "entry",
      targetInvoiceId: null
    })
    const [stored] = await database.select().from(timeEntries)

    expect(result).toEqual({ error: TOO_LARGE })
    expect(await database.select().from(invoices)).toEqual([])
    expect(stored?.invoicedInId).toBeNull()
  })

  test("refuses expenses that are too large to hold on one invoice and bills neither", async () => {
    const { convertBillableWork } = await import("../billing")

    const project = await makeProject({ currency: "EUR" })
    const largest = {
      projectId: project.id,
      amountCents: 8_188_362_958_855_446,
      rebillable: true,
      markupPercentage: "10.00"
    }
    const pair = [await makeExpense(largest), await makeExpense(largest)]

    const result = await convertBillableWork({
      timeEntryIds: [],
      expenseIds: pair.map((expense) => expense.id),
      grouping: "entry",
      targetInvoiceId: null
    })
    const stored = await database.select().from(expenses)

    expect(result).toEqual({ error: TOO_LARGE })
    expect(await database.select().from(invoices)).toEqual([])
    expect(stored.map((expense) => expense.invoicedInId)).toEqual([null, null])
  })

  // The three lines weigh 1:1:10, so a discount of 25.00 leaves 2.08⅓, 2.08⅓ and 20.83⅓. The cent
  // left over goes to the first line, which is already on the invoice.
  test("splits the discount again over the lines already there when it appends", async () => {
    const { convertBillableWork } = await import("../billing")
    const { listInvoiceLineItems } = await import("../queries")

    const project = await makeProject({ currency: "EUR" })
    const invoice = await makeInvoice({
      projectId: project.id,
      clientId: project.clientId,
      status: "draft",
      currency: "EUR",
      discountType: "fixed",
      discountAmountCents: 2500
    })

    await makeLineItem({ invoiceId: invoice.id, position: 0, unitPriceCents: 1000 })

    const small = await makeTimeEntry({ projectId: project.id, hourlyRateSnapshotCents: 1000 })
    const large = await makeTimeEntry({ projectId: project.id, hourlyRateSnapshotCents: 10_000 })

    const result = await convertBillableWork({
      timeEntryIds: [small.id, large.id],
      expenseIds: [],
      grouping: "entry",
      targetInvoiceId: invoice.id
    })
    const [stored] = await database.select().from(invoices)
    const lines = await listInvoiceLineItems(invoice.id)

    const totals = new Map(lines.map((line) => [line.unitPriceCents, line.totalCents]))

    expect("data" in result).toBe(true)
    expect(lines[0]?.totalCents).toBe(791)
    expect(totals.get(10_000)).toBe(7917)
    expect(stored?.totalCents).toBe(9500)
  })

  test("keeps the discount of each line already there when it appends", async () => {
    const { convertBillableWork } = await import("../billing")
    const { listInvoiceLineItems } = await import("../queries")

    const project = await makeProject({ currency: "EUR" })
    const invoice = await makeInvoice({
      projectId: project.id,
      clientId: project.clientId,
      status: "draft",
      currency: "EUR"
    })

    await makeLineItem({
      invoiceId: invoice.id,
      position: 0,
      unitPriceCents: 10_000,
      discountType: "percentage",
      discountPercentage: "10"
    })
    await makeLineItem({
      invoiceId: invoice.id,
      position: 1,
      unitPriceCents: 10_000,
      discountType: "fixed",
      discountAmountCents: 500
    })

    const entry = await makeTimeEntry({ projectId: project.id, hourlyRateSnapshotCents: 5000 })

    const result = await convertBillableWork({
      timeEntryIds: [entry.id],
      expenseIds: [],
      grouping: "entry",
      targetInvoiceId: invoice.id
    })
    const [stored] = await database.select().from(invoices)
    const lines = await listInvoiceLineItems(invoice.id)

    expect("data" in result).toBe(true)
    expect(lines.map((line) => line.totalCents)).toEqual([9000, 9500, 5000])
    expect(stored).toMatchObject({
      subtotalCents: 25_000,
      discountAmountTotalCents: 1500,
      totalCents: 23_500
    })
  })

  // The lines weigh 1:1:10, so no share of 25 comes out even. The line totals are compared and not
  // named, because which line takes the unit left over depends on the scale the amounts are stored
  // at.
  test.each(["EUR", "JPY", "KWD"])(
    "has the lines and totals of the proposal when the discount does not divide evenly in %s",
    async (currency) => {
      const reducedRate = await makeTaxRate({ percentage: "6" })
      const standardRate = await makeTaxRate({ percentage: "23" })

      const { proposal, invoice } = await invoiceNewProposal({
        currency,
        discount: { discountKind: "fixed", discountAmount: "25" },
        lineItems: [
          makeLineItemInput({ unitPrice: "10", taxRateId: reducedRate.id }),
          makeLineItemInput({ unitPrice: "10" }),
          makeLineItemInput({ unitPrice: "100", taxRateId: standardRate.id })
        ]
      })

      expect(invoice).toEqual(proposal)
      expect(invoice.subtotalCents).toBe(toStoredAmount("120", currency))
      expect(invoice.discountAmountTotalCents).toBe(toStoredAmount("25", currency))
    }
  )

  // Every step lands on a whole yen and a whole fils, whatever scale they are stored at. The euro
  // case is the one above: shares of 2.09, 2.08 and 20.83, so 6 % of 7.91 and 23 % of 79.17.
  test.each([
    {
      currency: "EUR",
      discount: { discountKind: "fixed", discountAmount: "25.00" },
      lines: [
        { quantity: "1", unitPrice: "10.00", percentage: "6" },
        { quantity: "1", unitPrice: "10.00", percentage: "0" },
        { quantity: "1", unitPrice: "100.00", percentage: "23" }
      ],
      lineTotals: ["8.38", "7.92", "97.38"],
      total: "113.68"
    },
    {
      currency: "JPY",
      discount: { discountKind: "percentage", discountPercentage: "10" },
      lines: [
        { quantity: "3", unitPrice: "500", percentage: "10" },
        { quantity: "2", unitPrice: "1000", percentage: "8" }
      ],
      lineTotals: ["1485", "1944"],
      total: "3429"
    },
    {
      currency: "KWD",
      discount: { discountKind: "percentage", discountPercentage: "10" },
      lines: [
        { quantity: "4", unitPrice: "1.25", percentage: "10" },
        { quantity: "2", unitPrice: "2", percentage: "0" }
      ],
      lineTotals: ["4.95", "3.6"],
      total: "8.55"
    }
  ])(
    "is $total $currency, as the proposal it is raised from",
    async ({ currency, discount, lines, lineTotals, total }) => {
      const typed = []

      for (const { percentage, ...line } of lines) {
        const taxRate = await makeTaxRate({ percentage })

        typed.push(makeLineItemInput({ ...line, taxRateId: taxRate.id }))
      }

      const { proposal, invoice } = await invoiceNewProposal({
        currency,
        discount,
        lineItems: typed
      })

      expect(invoice).toEqual(proposal)
      expect(invoice.totalCents).toBe(toStoredAmount(total, currency))
      expect(invoice.lines.map((line) => line.totalCents)).toEqual(
        lineTotals.map((lineTotal) => toStoredAmount(lineTotal, currency))
      )
    }
  )
})
