import { asc, eq } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { creditNotes, invoices, lineItems, settings } from "@/database/schema"
import { StoredAmountError } from "@/database/storedAmount"

import {
  makeCreditNote,
  makeInvoice,
  makeLineItem,
  makeSettings,
  makeTaxRate,
  makeTemplate,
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

const ownerId = "00000000-0000-4000-8000-000000000e12"
const ownerEmail = "owner-credit-note-pricing@example.com"

const TOO_LARGE = "The amounts on this credit note are too large. Lower a quantity or a price"

function makeLineItemInput(overrides?: Record<string, unknown>) {
  return {
    description: "Cancelled sprint",
    unit: "",
    quantity: "1",
    unitPrice: "100.00",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    taxRateId: "",
    ...overrides
  }
}

async function readCreditNote() {
  const [creditNote] = await database.select().from(creditNotes)

  if (!creditNote) throw new Error("readCreditNote: no credit note stored")

  const lines = await database
    .select()
    .from(lineItems)
    .where(eq(lineItems.creditNoteId, creditNote.id))
    .orderBy(asc(lineItems.position))

  return { creditNote, lines }
}

describe("the amounts of a credit note", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings({ nextCreditNoteNumber: 1 })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: "session-credit-note-pricing-owner" },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  // 0.29 × 0.50 is 0.145, one cent less as floats, which would leave a cent of the invoice open.
  test("settles an invoice of 0.15 with the cent that floats lose", async () => {
    const { createCreditNote } = await import("../mutations")

    const invoice = await makeInvoice({ status: "sent", currency: "EUR", totalCents: 15 })

    await createCreditNote({
      invoiceId: invoice.id,
      reason: "",
      lineItems: [makeLineItemInput({ quantity: "0.29", unitPrice: "0.50" })]
    })

    const { creditNote, lines } = await readCreditNote()
    const [settled] = await database.select().from(invoices)

    expect(creditNote.totalCents).toBe(15)
    expect(lines).toEqual([
      expect.objectContaining({
        quantity: "0.290000",
        unitPrice: "0.5000000000",
        totalCents: 15
      })
    ])
    expect(settled?.status).toBe("paid")
  })

  // 0.0042 × 12,345 is 51.849.
  test("credits a price below a cent", async () => {
    const { createCreditNote } = await import("../mutations")
    const { buildCreditNotePdfDocument } = await import("../pdfDocument")
    const { getCreditNoteDetail } = await import("../queries")

    const invoice = await makeInvoice({ status: "sent", currency: "EUR", totalCents: 30_000 })

    await createCreditNote({
      invoiceId: invoice.id,
      reason: "",
      lineItems: [makeLineItemInput({ quantity: "12345", unitPrice: "0.0042" })]
    })

    const { creditNote, lines } = await readCreditNote()
    const detail = await getCreditNoteDetail({ id: creditNote.id })
    const document = await buildCreditNotePdfDocument(creditNote.id)

    expect(creditNote.totalCents).toBe(5185)
    expect(lines).toEqual([
      expect.objectContaining({ unitPrice: "0.0042000000", totalCents: 5185 })
    ])
    expect(detail?.lineItems).toEqual([expect.objectContaining({ unitPrice: "0.0042" })])
    expect(document?.html).toContain("€0.0042")
  })

  // 100.00 less 10 % is 90.00 and 23 % of that is 20.70. 100.00 less 5.00 is 95.00.
  test("stores a line net of its discount, with the tax on what is left", async () => {
    const { createCreditNote } = await import("../mutations")

    const invoice = await makeInvoice({ status: "sent", currency: "EUR", totalCents: 30_000 })
    const taxRate = await makeTaxRate({ percentage: "23" })

    await createCreditNote({
      invoiceId: invoice.id,
      reason: "",
      lineItems: [
        makeLineItemInput({
          discountKind: "percentage",
          discountPercentage: "10.00",
          taxRateId: taxRate.id
        }),
        makeLineItemInput({ discountKind: "fixed", discountAmount: "5.00" })
      ]
    })

    const { creditNote, lines } = await readCreditNote()

    expect(lines).toEqual([
      expect.objectContaining({
        discountPercentage: "10.000000",
        taxPercentageSnapshot: "23.000000",
        subtotalCents: 9000,
        taxAmountCents: 2070,
        totalCents: 11_070
      }),
      expect.objectContaining({
        discountAmountCents: 500,
        taxPercentageSnapshot: "0.000000",
        subtotalCents: 9500,
        taxAmountCents: 0,
        totalCents: 9500
      })
    ])
    expect(creditNote).toMatchObject({
      subtotalCents: 18_500,
      taxAmountCents: 2070,
      totalCents: 20_570
    })
  })

  // 1.234567 × 100.00 is 123.46, which 12.5 % takes 15.43 off, and 9.975 % of the 108.03 left is
  // 10.78. The built-in layout has no discount column, so the owner's template has to place it.
  test("prints six decimals and the discount of a line on the document", async () => {
    const { createCreditNote } = await import("../mutations")
    const { buildCreditNotePdfDocument } = await import("../pdfDocument")

    const invoice = await makeInvoice({ status: "sent", currency: "EUR", totalCents: 30_000 })
    const taxRate = await makeTaxRate({ percentage: "9.975" })

    await makeTemplate({
      type: "credit_note",
      isDefault: true,
      blocks: [
        {
          id: "line-items",
          type: "table",
          layout: { x: 0, y: 0, width: 696, height: 240 },
          hidden: false,
          locked: false,
          content: {
            source: "lineItems",
            columns: [
              { id: "quantity", header: "Qty", width: null, binding: "lineItem.quantity" },
              { id: "discount", header: "Discount", width: null, binding: "lineItem.discount" },
              { id: "tax", header: "Tax", width: null, binding: "lineItem.taxPercentage" },
              { id: "total", header: "Total", width: null, binding: "lineItem.total" }
            ],
            rows: []
          }
        }
      ]
    })

    await createCreditNote({
      invoiceId: invoice.id,
      reason: "",
      lineItems: [
        makeLineItemInput({
          quantity: "1.234567",
          discountKind: "percentage",
          discountPercentage: "12.5",
          taxRateId: taxRate.id
        }),
        makeLineItemInput({ discountKind: "fixed", discountAmount: "5.00" })
      ]
    })

    const { creditNote } = await readCreditNote()
    const document = await buildCreditNotePdfDocument(creditNote.id)

    const cells = [...(document?.html ?? "").matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map(
      ([, text]) => text
    )

    expect(cells).toEqual([
      ...["1.234567", "12.5%", "9.975%", "€118.81"],
      ...["1", "€5.00", "0%", "€95.00"]
    ])
  })

  test("shows the quantities and percentages of a credit note without trailing zeros", async () => {
    const { getCreditNoteDetail } = await import("../queries")

    const creditNote = await makeCreditNote()

    await makeLineItem({
      creditNoteId: creditNote.id,
      quantity: "1.50",
      discountType: "percentage",
      discountPercentage: "10.00",
      taxPercentageSnapshot: "23.00"
    })

    const detail = await getCreditNoteDetail({ id: creditNote.id })

    expect(detail?.lineItems).toEqual([
      expect.objectContaining({ quantity: "1.5", discountPercentage: "10", taxPercentage: "23" })
    ])
  })

  test.each([
    { currency: "JPY", unitPrice: "500", total: "1500" },
    { currency: "KWD", unitPrice: "1.25", total: "3.750" }
  ])(
    "prices three units at $unitPrice in $currency, the currency of the invoice",
    async ({ currency, unitPrice, total }) => {
      const { createCreditNote } = await import("../mutations")

      const invoice = await makeInvoice({
        status: "sent",
        currency,
        totalCents: toStoredAmount("5000", currency)
      })

      await createCreditNote({
        invoiceId: invoice.id,
        reason: "",
        lineItems: [makeLineItemInput({ quantity: "3", unitPrice })]
      })

      const { creditNote } = await readCreditNote()

      expect(creditNote).toMatchObject({ currency, totalCents: toStoredAmount(total, currency) })
    }
  )

  test.each([
    { currency: "JPY", discountAmount: "500", total: "1500" },
    { currency: "KWD", discountAmount: "1.250", total: "1998.750" }
  ])(
    "takes $discountAmount $currency off a line when the form claims EUR",
    async ({ currency, discountAmount, total }) => {
      const { createCreditNote } = await import("../mutations")

      const invoice = await makeInvoice({
        status: "sent",
        currency,
        totalCents: toStoredAmount("5000", currency)
      })

      await createCreditNote({
        invoiceId: invoice.id,
        currency: "EUR",
        reason: "",
        lineItems: [makeLineItemInput({ unitPrice: "2000", discountKind: "fixed", discountAmount })]
      })

      const { creditNote, lines } = await readCreditNote()

      expect(creditNote).toMatchObject({ currency, totalCents: toStoredAmount(total, currency) })
      expect(lines).toEqual([
        expect.objectContaining({
          discountType: "fixed",
          discountAmountCents: toStoredAmount(discountAmount, currency)
        })
      ])
    }
  )

  // A discount read as none would credit the full price.
  test.each([
    { currency: "EUR", amount: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "JPY", amount: "12.34", message: "Amounts in JPY cannot have decimals" },
    { currency: "EUR", amount: "90071992547409.92", message: "This amount is too large" }
  ])("refuses a discount of $amount $currency on a line", async ({ currency, amount, message }) => {
    const { createCreditNote } = await import("../mutations")

    const invoice = await makeInvoice({ status: "sent", currency, totalCents: 30_000 })

    const result = await createCreditNote({
      invoiceId: invoice.id,
      currency: "KWD",
      reason: "",
      lineItems: [makeLineItemInput({ discountKind: "fixed", discountAmount: amount })]
    })
    const [settingsRow] = await database.select().from(settings)

    expect(result).toEqual({ error: message })
    expect(await database.select().from(creditNotes)).toEqual([])
    expect(await database.select().from(invoices)).toEqual([invoice])
    expect(settingsRow?.nextCreditNoteNumber).toBe(1)
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test.each([
    {
      part: "a line",
      lines: [makeLineItemInput({ quantity: "99999999.99", unitPrice: "90071992547409.91" })]
    },
    { part: "a unit price", lines: [makeLineItemInput({ unitPrice: "999999999999999999" })] },
    {
      part: "the sum of two lines",
      lines: [
        makeLineItemInput({ unitPrice: "90071992547409.91" }),
        makeLineItemInput({ unitPrice: "0.01" })
      ]
    }
  ])("refuses a credit note when $part is too large to hold", async ({ lines }) => {
    const { createCreditNote } = await import("../mutations")

    const invoice = await makeInvoice({ status: "sent", currency: "EUR", totalCents: 30_000 })

    const result = await createCreditNote({ invoiceId: invoice.id, reason: "", lineItems: lines })
    const [settingsRow] = await database.select().from(settings)
    const [untouched] = await database.select().from(invoices)

    expect(result).toEqual({ error: TOO_LARGE })
    expect(await database.select().from(creditNotes)).toEqual([])
    expect(settingsRow?.nextCreditNoteNumber).toBe(1)
    expect(untouched).toEqual(invoice)
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // Every page that shows an invoice reads what was credited on it, so a sum it cannot read would
  // fail them all.
  test("refuses a credit note that takes what is credited on its invoice past the limit", async () => {
    const { createCreditNote } = await import("../mutations")

    const invoice = await makeInvoice({ status: "sent", currency: "EUR", totalCents: 30_000 })
    const credit = (unitPrice: string) =>
      createCreditNote({
        invoiceId: invoice.id,
        reason: "",
        lineItems: [makeLineItemInput({ unitPrice })]
      })

    const largest = await credit("90071992547409.91")
    const onePastIt = await credit("0.01")
    const stored = await database.select().from(creditNotes)

    expect(largest).toEqual({ data: { id: expect.any(String) } })
    expect(onePastIt).toEqual({ error: "Failed to issue credit note" })
    expect(stored.map(({ totalCents }) => totalCents)).toEqual([9_007_199_254_740_991])
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({ action: "createCreditNote", err: expect.any(StoredAmountError) }),
      expect.any(String)
    )
  })
})
