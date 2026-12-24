import { eq } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { invoices, lineItems, settings } from "@/database/schema"

import {
  makeExpense,
  makeLineItem,
  makeProject,
  makeProposal,
  makeSettings,
  makeTaxRate,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"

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

const ownerId = "00000000-0000-4000-8000-000000000c13"
const ownerEmail = "owner-invoice-decimals@example.com"

function makeInvoiceInput(lineItem: Record<string, unknown>) {
  return {
    currency: "EUR",
    templateId: "",
    issueDate: "",
    dueDate: "",
    notes: "",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    lineItems: [
      {
        description: "Implementation sprint",
        unit: "hour",
        quantity: "1",
        unitPrice: "100.00",
        discountKind: "none",
        discountPercentage: "",
        discountAmount: "",
        taxRateId: "",
        ...lineItem
      }
    ]
  }
}

describe("the decimals of an invoice line", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings({ nextInvoiceNumber: 1 })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: "session-invoice-decimals-owner" },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  // 1.234567 × 100.00 is 123.46, and 9.975 % of that is 12.32.
  test("carries six decimals from the form to the document and back", async () => {
    const { createInvoice, updateInvoice } = await import("../mutations")
    const { getInvoiceForEdit } = await import("../queries")
    const { buildInvoiceDocumentData } = await import("../documentData")

    const project = await makeProject()
    const taxRate = await makeTaxRate({ percentage: "9.975" })

    await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({ quantity: "1.234567", taxRateId: taxRate.id })
    })

    const [stored] = await database.select().from(invoices)

    if (!stored) throw new Error("no invoice stored")

    const form = await getInvoiceForEdit({ id: stored.id })
    const document = await buildInvoiceDocumentData(stored.id)

    expect(stored.totalCents).toBe(13_578)
    expect(form?.lineItems).toEqual([expect.objectContaining({ quantity: "1.234567" })])
    expect(document?.renderData.lineItems).toEqual([
      expect.objectContaining({
        "lineItem.quantity": "1.234567",
        "lineItem.taxPercentage": "9.975%",
        "lineItem.total": "€135.78"
      })
    ])

    const saved = await updateInvoice(form)

    expect(saved).toEqual({ data: { invoice: form } })
  })

  // 0.0042 × 12,345 is 51.849.
  test("carries a price below a cent from the form to the document and back", async () => {
    const { createInvoice, updateInvoice } = await import("../mutations")
    const { getInvoiceDetail, getInvoiceForEdit } = await import("../queries")
    const { buildInvoiceDocumentData } = await import("../documentData")

    const project = await makeProject()

    await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({ quantity: "12345", unitPrice: "0.0042" })
    })

    const [stored] = await database.select().from(invoices)

    if (!stored) throw new Error("no invoice stored")

    const form = await getInvoiceForEdit({ id: stored.id })
    const detail = await getInvoiceDetail({ id: stored.id })
    const document = await buildInvoiceDocumentData(stored.id)

    expect(stored.totalCents).toBe(5185)
    expect(form?.lineItems).toEqual([expect.objectContaining({ unitPrice: "0.0042" })])
    expect(detail?.lineItems).toEqual([expect.objectContaining({ unitPrice: "0.0042" })])
    expect(document?.renderData.lineItems).toEqual([
      expect.objectContaining({ "lineItem.unitPrice": "€0.0042", "lineItem.total": "€51.85" })
    ])

    const saved = await updateInvoice(form)
    const [line] = await database.select().from(lineItems)

    expect(saved).toEqual({ data: { invoice: form } })
    expect(line).toMatchObject({ unitPrice: "0.0042000000", totalCents: 5185 })
  })

  test("gives the form a whole price with the decimals of its currency", async () => {
    const { createInvoice, updateInvoice } = await import("../mutations")
    const { getInvoiceForEdit } = await import("../queries")

    const project = await makeProject()

    await createInvoice({ projectId: project.id, ...makeInvoiceInput({ unitPrice: "95" }) })

    const [stored] = await database.select().from(invoices)
    const form = await getInvoiceForEdit({ id: stored?.id })

    expect(form?.lineItems).toEqual([expect.objectContaining({ unitPrice: "95.00" })])

    const saved = await updateInvoice(form)

    expect(saved).toEqual({ data: { invoice: form } })
  })

  test("keeps a proposal's price below a cent on the invoice raised from it", async () => {
    const { createInvoiceFromProposal } = await import("../conversion")

    const project = await makeProject()
    const proposal = await makeProposal({
      projectId: project.id,
      status: "accepted",
      issuedAt: new Date("2026-07-01T00:00:00.000Z"),
      respondedAt: new Date("2026-07-05T00:00:00.000Z"),
      respondedIp: "203.0.113.10",
      currency: "EUR"
    })

    await makeLineItem({ proposalId: proposal.id, quantity: "12345", unitPrice: "0.0042" })

    await createInvoiceFromProposal({ proposalId: proposal.id })

    const [stored] = await database.select().from(invoices)
    const lines = await database
      .select()
      .from(lineItems)
      .where(eq(lineItems.invoiceId, stored?.id ?? ""))

    expect(stored?.totalCents).toBe(5185)
    expect(lines).toEqual([
      expect.objectContaining({ unitPrice: "0.0042000000", totalCents: 5185 })
    ])
  })

  // The quantity is a millionth, so both prices are worth amounts an invoice can hold and only the
  // digits of the price can be at fault.
  test.each(["1000000000000000000", "0.00000000001"])(
    "refuses the unit price %s, which its column cannot hold, with a message about it",
    async (unitPrice) => {
      const { createInvoice } = await import("../mutations")

      const project = await makeProject()

      const result = await createInvoice({
        projectId: project.id,
        ...makeInvoiceInput({ quantity: "0.000001", unitPrice })
      })

      expect(result).toEqual({
        error:
          "Unit price must be zero or more with at most 18 digits before the decimal point and 10 after it"
      })
      expect(await database.select().from(invoices)).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  // Its price is zero, so no amount is too large and only the quantity can be at fault.
  test("refuses a quantity its column cannot hold with a message about it", async () => {
    const { createInvoice } = await import("../mutations")

    const project = await makeProject()

    const result = await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({ quantity: "9".repeat(900_000), unitPrice: "0" })
    })

    expect(result).toEqual({
      error:
        "Quantity must be a positive number with at most 14 digits before the decimal point and 6 after it"
    })
    expect(await database.select().from(invoices)).toEqual([])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("names the markup in the number format of the instance", async () => {
    const { convertBillableWork } = await import("../billing")

    await database.update(settings).set({ defaultLocale: "de-DE" })

    const expense = await makeExpense({
      projectId: (await makeProject({ currency: "EUR" })).id,
      markupPercentage: "12.5",
      rebillable: true,
      description: "Stock photography"
    })

    await convertBillableWork({
      timeEntryIds: [],
      expenseIds: [expense.id],
      grouping: "entry",
      targetInvoiceId: null
    })

    const [line] = await database.select().from(lineItems)

    expect(line?.description).toBe("Stock photography (incl. 12,5% markup)")
  })
})
