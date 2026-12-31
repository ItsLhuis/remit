import { eq } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, invoices } from "@/database/schema"

import { makeInvoice, makeSettings, makeTemplate, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  enqueueJob: vi.fn(),
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn(),
  revalidatePath: vi.fn()
}))

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath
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
  emit: mocks.emit
}))

vi.mock("@/lib/jobs", () => ({
  enqueueJob: mocks.enqueueJob
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000c02"
const ownerSessionId = "session-invoices-owner"
const ownerEmail = "owner-late-fee@example.com"

function textBlock(html: string) {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    type: "text" as const,
    layout: { x: 0, y: 0, width: 400, height: 40 },
    hidden: false,
    locked: false,
    rotation: 0,
    content: { html }
  }
}

describe("invoice late fee adjustment", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings({ invoicePrefix: "INV-", nextInvoiceNumber: 1, numberPaddingWidth: 4 })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  test("moves the invoice total by the difference when the fee is overridden", async () => {
    const { adjustInvoiceLateFee } = await import("../mutations")

    const invoice = await makeInvoice({
      status: "sent",
      subtotalCents: 100_000,
      totalCents: 105_000,
      lateFeeCents: 5_000
    })

    const result = await adjustInvoiceLateFee({ id: invoice.id, lateFee: "20.00" })

    expect(result).toEqual({ data: { id: invoice.id, lateFeeCents: 2_000 } })

    const [stored] = await database.select().from(invoices).where(eq(invoices.id, invoice.id))

    expect(stored).toMatchObject({ lateFeeCents: 2_000, totalCents: 102_000 })
  })

  test("settles the invoice when waiving the fee covers the whole remaining balance", async () => {
    const { adjustInvoiceLateFee } = await import("../mutations")

    const invoice = await makeInvoice({
      status: "sent",
      subtotalCents: 100_000,
      totalCents: 105_000,
      amountPaidCents: 100_000,
      lateFeeCents: 5_000
    })

    await adjustInvoiceLateFee({ id: invoice.id, lateFee: "0" })

    const [stored] = await database.select().from(invoices).where(eq(invoices.id, invoice.id))

    expect(stored).toMatchObject({ lateFeeCents: 0, totalCents: 100_000, status: "paid" })
    expect(stored?.paidAt).not.toBeNull()
  })

  test("refuses to lower the fee below what the client has already paid", async () => {
    const { adjustInvoiceLateFee } = await import("../mutations")

    const invoice = await makeInvoice({
      status: "paid",
      subtotalCents: 100_000,
      totalCents: 105_000,
      amountPaidCents: 105_000,
      paidAt: new Date("2026-08-01T00:00:00.000Z"),
      lateFeeCents: 5_000
    })

    const result = await adjustInvoiceLateFee({ id: invoice.id, lateFee: "0" })

    expect("error" in result).toBe(true)

    const [stored] = await database.select().from(invoices).where(eq(invoices.id, invoice.id))

    expect(stored).toMatchObject({ lateFeeCents: 5_000, totalCents: 105_000 })
  })

  test.each([
    { size: "takes the total beyond the largest amount", lateFee: "50.01" },
    { size: "is too large by itself", lateFee: "90071992547409.93" }
  ])("refuses a fee that $size", async ({ lateFee }) => {
    const { adjustInvoiceLateFee } = await import("../mutations")

    const invoice = await makeInvoice({
      status: "sent",
      subtotalCents: 9_007_199_254_735_991,
      totalCents: 9_007_199_254_740_991,
      lateFeeCents: 5_000
    })

    const result = await adjustInvoiceLateFee({ id: invoice.id, lateFee })

    expect(result).toEqual({
      error: "This fee would make the invoice total too large. Enter a lower fee"
    })
    expect(mocks.enqueueJob).not.toHaveBeenCalled()

    const [stored] = await database.select().from(invoices).where(eq(invoices.id, invoice.id))
    const adjustments = await database
      .select({ seq: auditLogs.seq })
      .from(auditLogs)
      .where(eq(auditLogs.event, "invoice.late_fee.adjusted"))

    expect(stored).toMatchObject({ lateFeeCents: 5_000, totalCents: 9_007_199_254_740_991 })
    expect(adjustments).toEqual([])
  })

  test.each([
    { currency: "JPY", lateFee: "300", total: "1300" },
    { currency: "KWD", lateFee: "1.250", total: "1001.250" }
  ])(
    "reads a fee in $currency, the currency of the invoice, when its form claims EUR",
    async ({ currency, lateFee, total }) => {
      const { adjustInvoiceLateFee } = await import("../mutations")

      const invoice = await makeInvoice({
        status: "sent",
        currency,
        subtotalCents: toStoredAmount("1000", currency),
        totalCents: toStoredAmount("1500", currency),
        lateFeeCents: toStoredAmount("500", currency)
      })

      const result = await adjustInvoiceLateFee({ id: invoice.id, currency: "EUR", lateFee })
      const [stored] = await database.select().from(invoices).where(eq(invoices.id, invoice.id))

      expect(result).toEqual({
        data: { id: invoice.id, lateFeeCents: toStoredAmount(lateFee, currency) }
      })
      expect(stored).toMatchObject({
        lateFeeCents: toStoredAmount(lateFee, currency),
        totalCents: toStoredAmount(total, currency)
      })
    }
  )

  test.each([
    { currency: "EUR", lateFee: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "JPY", lateFee: "12.34", message: "Amounts in JPY cannot have decimals" }
  ])("refuses a fee of $lateFee $currency", async ({ currency, lateFee, message }) => {
    const { adjustInvoiceLateFee } = await import("../mutations")

    const invoice = await makeInvoice({
      status: "sent",
      currency,
      subtotalCents: 100_000,
      totalCents: 105_000,
      lateFeeCents: 5_000
    })

    const result = await adjustInvoiceLateFee({ id: invoice.id, currency: "KWD", lateFee })

    expect(result).toEqual({ error: message })
    expect(await database.select().from(invoices)).toEqual([invoice])
    expect(await database.select().from(auditLogs)).toEqual([])
    expect(mocks.enqueueJob).not.toHaveBeenCalled()
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("refuses an invoice that carries no late fee", async () => {
    const { adjustInvoiceLateFee } = await import("../mutations")

    const invoice = await makeInvoice({ status: "sent", totalCents: 100_000 })

    const result = await adjustInvoiceLateFee({ id: invoice.id, lateFee: "10.00" })

    expect("error" in result).toBe(true)
  })

  test("refuses a role that is not the owner", async () => {
    const { adjustInvoiceLateFee } = await import("../mutations")

    mocks.getCurrentRole.mockResolvedValue("accountant")

    const invoice = await makeInvoice({
      status: "sent",
      totalCents: 105_000,
      lateFeeCents: 5_000
    })

    const result = await adjustInvoiceLateFee({ id: invoice.id, lateFee: "0" })

    expect("error" in result).toBe(true)

    const [stored] = await database.select().from(invoices).where(eq(invoices.id, invoice.id))

    expect(stored?.lateFeeCents).toBe(5_000)
  })

  test("writes an audit entry naming both amounts and the currency of the invoice", async () => {
    const { adjustInvoiceLateFee } = await import("../mutations")

    const invoice = await makeInvoice({
      status: "sent",
      currency: "JPY",
      subtotalCents: 100_000,
      totalCents: 105_000,
      lateFeeCents: 5_000
    })

    await adjustInvoiceLateFee({ id: invoice.id, lateFee: "0" })

    const [entry] = await database
      .select({ metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(eq(auditLogs.event, "invoice.late_fee.adjusted"))

    expect(entry?.metadata).toMatchObject({
      previousCents: 5_000,
      feeCents: 0,
      currency: "JPY"
    })
  })
})

describe("invoice late fee on the document", () => {
  beforeEach(async () => {
    await makeSettings({ invoicePrefix: "INV-", nextInvoiceNumber: 1, numberPaddingWidth: 4 })
  })

  test("reports the fee as printed when the invoice renders with the built-in layout", async () => {
    const { getInvoiceDetail } = await import("../queries")

    const invoice = await makeInvoice({ status: "sent", totalCents: 105_000, lateFeeCents: 5_000 })

    const detail = await getInvoiceDetail({ id: invoice.id })

    expect(detail?.lateFee?.shownOnDocument).toBe(true)
  })

  test("flags a fee the invoice's own template leaves off the document", async () => {
    const { getInvoiceDetail } = await import("../queries")

    const template = await makeTemplate({ blocks: [textBlock("Total {{invoice.total}}")] })
    const invoice = await makeInvoice({
      status: "sent",
      templateId: template.id,
      totalCents: 105_000,
      lateFeeCents: 5_000
    })

    const detail = await getInvoiceDetail({ id: invoice.id })

    expect(detail?.lateFee?.shownOnDocument).toBe(false)
  })

  test("reports the fee as printed when the template places the variable", async () => {
    const { getInvoiceDetail } = await import("../queries")

    const template = await makeTemplate({
      blocks: [textBlock("Late fee {{invoice.lateFee}}, total {{invoice.total}}")]
    })
    const invoice = await makeInvoice({
      status: "sent",
      templateId: template.id,
      totalCents: 105_000,
      lateFeeCents: 5_000
    })

    const detail = await getInvoiceDetail({ id: invoice.id })

    expect(detail?.lateFee?.shownOnDocument).toBe(true)
  })
})
