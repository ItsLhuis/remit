import { beforeEach, describe, expect, test, vi } from "vitest"

import { invoices, lineItems, settings } from "@/database/schema"
import { StoredAmountError } from "@/database/storedAmount"

import { makeInvoice, makeLineItem, makeProject, makeSettings, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { storeUnreadableAmount } from "@/tests/integration/unreadableAmounts"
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

const ownerId = "00000000-0000-4000-8000-000000000c13"
const ownerEmail = "owner-invoice-discounts@example.com"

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

// A fixed discount that cannot be stored would otherwise read as no discount, and the client would
// be billed in full.
const refusedDiscounts = [
  { typed: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
  { typed: "90071992547409.92", message: "This amount is too large" },
  { typed: "99999999999999999999", message: "This amount is too large" }
].flatMap(({ typed, message }) => {
  const discount = { discountKind: "fixed", discountAmount: typed }

  return [
    { part: "the document", typed, message, overrides: discount },
    { part: "a line", typed, message, overrides: { lineItems: [makeLineItemInput(discount)] } }
  ]
})

describe("a fixed discount on an invoice", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings({ nextInvoiceNumber: 1 })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: "session-invoice-discounts-owner" },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  test.each(refusedDiscounts)(
    "refuses a new invoice with a discount of $typed on $part",
    async ({ overrides, message }) => {
      const { createInvoice } = await import("../mutations")

      const project = await makeProject()

      const result = await createInvoice({ projectId: project.id, ...makeInvoiceInput(overrides) })
      const [settingsRow] = await database.select().from(settings)

      expect(result).toEqual({ error: message })
      expect(await database.select().from(invoices)).toEqual([])
      expect(settingsRow?.nextInvoiceNumber).toBe(1)
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test("logs a fault, and blames nothing that was typed, when the stored one cannot be read", async () => {
    const { updateInvoice } = await import("../mutations")

    const { id } = await makeInvoice({
      status: "draft",
      discountType: "fixed",
      discountAmountCents: 100
    })

    await storeUnreadableAmount(invoices.discountAmountCents, id)

    const result = await updateInvoice({ id, ...makeInvoiceInput({ notes: "Changed" }) })
    const stored = await database.select({ notes: invoices.notes }).from(invoices)

    expect(result).toEqual({ error: "Failed to update invoice" })
    expect(stored).toEqual([{ notes: null }])
    expect(mocks.loggerError).toHaveBeenCalledWith(
      {
        action: "updateInvoice",
        userId: ownerId,
        invoiceId: id,
        err: expect.any(StoredAmountError)
      },
      "Invoice action failed"
    )
  })

  test.each(refusedDiscounts)(
    "keeps a draft as it was when it is saved with a discount of $typed on $part",
    async ({ overrides, message }) => {
      const { updateInvoice } = await import("../mutations")

      const invoice = await makeInvoice({ status: "draft" })
      const line = await makeLineItem({ invoiceId: invoice.id })

      const result = await updateInvoice({ id: invoice.id, ...makeInvoiceInput(overrides) })

      expect(result).toEqual({ error: message })
      expect(await database.select().from(invoices)).toEqual([invoice])
      expect(await database.select().from(lineItems)).toEqual([line])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test.each([
    { currency: "JPY", typed: "500" },
    { currency: "KWD", typed: "1.250" }
  ])("stores a discount of $typed $currency and shows it again", async ({ currency, typed }) => {
    const { createInvoice, updateInvoice } = await import("../mutations")

    const project = await makeProject()
    const discount = { discountKind: "fixed", discountAmount: typed }

    const created = await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({
        currency,
        ...discount,
        lineItems: [makeLineItemInput({ unitPrice: "9000", ...discount })]
      })
    })

    if ("error" in created) throw new Error(created.error)

    const { invoice: form } = created.data
    const saved = await updateInvoice(form)
    const [stored] = await database.select().from(invoices)
    const [line] = await database.select().from(lineItems)

    expect(form).toMatchObject({ discountAmount: typed, lineItems: [{ discountAmount: typed }] })
    expect(saved).toEqual({ data: { invoice: form } })
    expect(stored?.discountAmountCents).toBe(toStoredAmount(typed, currency))
    expect(line?.discountAmountCents).toBe(toStoredAmount(typed, currency))
  })
})
