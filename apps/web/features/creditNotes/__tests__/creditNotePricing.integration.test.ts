import { asc, eq } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { creditNotes, invoices, lineItems, settings } from "@/database/schema"

import {
  makeCreditNote,
  makeInvoice,
  makeLineItem,
  makeSettings,
  makeTaxRate,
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
      expect.objectContaining({ quantity: "0.29", unitPriceCents: 50, totalCents: 15 })
    ])
    expect(settled?.status).toBe("paid")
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
        discountPercentage: "10.00",
        taxPercentageSnapshot: "23.00",
        subtotalCents: 9000,
        taxAmountCents: 2070,
        totalCents: 11_070
      }),
      expect.objectContaining({
        discountAmountCents: 500,
        taxPercentageSnapshot: "0.00",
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
    {
      part: "a line",
      lines: [makeLineItemInput({ quantity: "99999999.99", unitPrice: "90071992547409.91" })]
    },
    { part: "a unit price", lines: [makeLineItemInput({ unitPrice: "99999999999999999999" })] },
    {
      part: "a unit price of 400 digits",
      lines: [makeLineItemInput({ unitPrice: "9".repeat(400) })]
    },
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
})
