import { beforeEach, describe, expect, test, vi } from "vitest"

import { invoices, lineItems, settings, timeEntries } from "@/database/schema"

import {
  makeInvoice,
  makeLineItem,
  makeProject,
  makeSettings,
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
    expect(line).toMatchObject({ quantity: "0.29", unitPriceCents: 50, totalCents: 15 })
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

  test("refuses work whose amount is too large to hold without billing anything", async () => {
    const { convertBillableWork } = await import("../billing")

    const project = await makeProject({ currency: "EUR" })
    const entry = await makeTimeEntry({
      projectId: project.id,
      durationSeconds: 7200,
      hourlyRateSnapshotCents: 9_007_199_254_740_991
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
    expect(mocks.loggerError).not.toHaveBeenCalled()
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
})
