import { eq, sql } from "drizzle-orm"

import { describe, expect, test } from "vitest"

import { formatCentsForInput, formatCurrency } from "@remit/core"

import { invoices } from "@/database/schema"

import { fromStripeAmount, toStripeAmount } from "@/features/payments/services"

import { makeInvoice } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

import { toMajorUnitsSql } from "../majorUnits"

// An amount is stored without its scale, so every reader has to assume the same one. Each amount
// here is typed, stored on an invoice and read back through one reader at a time. No stored integer
// is named: a reader that assumes another scale fails, whatever the scale is.
async function readStoredAmount(typed: string, currency: string): Promise<number> {
  const invoice = await makeInvoice({
    status: "sent",
    currency,
    totalCents: toStoredAmount(typed, currency)
  })

  return Number(invoice.totalCents)
}

describe("the scale of a stored amount", () => {
  test.each([
    { typed: "12.34", currency: "EUR", shown: "€12.34" },
    { typed: "500", currency: "JPY", shown: "¥500" },
    { typed: "1.250", currency: "KWD", shown: "KWD\u00a01.250" },
    { typed: "5", currency: "UGX", shown: "UGX\u00a05" },
    { typed: "7.50", currency: "MGA", shown: "MGA\u00a07.50" }
  ])("shows $typed $currency as it was typed", async ({ typed, currency, shown }) => {
    const amount = await readStoredAmount(typed, currency)

    expect(formatCurrency(amount, currency, "en-US")).toBe(shown)
    expect(formatCentsForInput(amount, currency)).toBe(typed)
  })

  test.each([
    { typed: "12.34", currency: "EUR" },
    { typed: "500", currency: "JPY" },
    { typed: "1.250", currency: "KWD" },
    { typed: "5", currency: "UGX" },
    { typed: "7.50", currency: "MGA" }
  ])("compares $typed $currency in a query as it was typed", async ({ typed, currency }) => {
    const invoice = await makeInvoice({
      currency,
      totalCents: toStoredAmount(typed, currency)
    })
    const majorUnits = toMajorUnitsSql(invoices.totalCents, invoices.currency)

    const [row] = await database
      .select({ isTyped: sql<boolean>`${majorUnits} = ${typed}::numeric` })
      .from(invoices)
      .where(eq(invoices.id, invoice.id))

    expect(row?.isTyped).toBe(true)
  })

  test.each([
    { typed: "12.34", currency: "EUR", stripeAmount: 1234 },
    { typed: "500", currency: "JPY", stripeAmount: 500 },
    { typed: "5", currency: "UGX", stripeAmount: 500 },
    { typed: "7.00", currency: "MGA", stripeAmount: 7 }
  ])(
    "charges $typed $currency as $stripeAmount and reads it back",
    async ({ typed, currency, stripeAmount }) => {
      const amount = await readStoredAmount(typed, currency)

      expect(toStripeAmount(amount, currency)).toBe(stripeAmount)
      expect(formatCentsForInput(fromStripeAmount(stripeAmount, currency), currency)).toBe(typed)
    }
  )
})
