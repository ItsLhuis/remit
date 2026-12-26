import { eq, sql } from "drizzle-orm"

import { beforeEach, describe, expect, test } from "vitest"

import { invoices, lineItems } from "@/database/schema"
import { readStoredAmount, StoredAmountError } from "@/database/storedAmount"

import { makeInvoice, makeLineItem } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { storeUnreadableAmount } from "@/tests/integration/unreadableAmounts"

const LARGEST = 9_007_199_254_740_991

let invoiceId: string
let lineId: string

beforeEach(async () => {
  const invoice = await makeInvoice({ totalCents: LARGEST })
  const line = await makeLineItem({ invoiceId: invoice.id, totalCents: LARGEST })

  invoiceId = invoice.id
  lineId = line.id
})

const readInvoice = () => database.select().from(invoices).where(eq(invoices.id, invoiceId))

const readInvoiceWithLines = () =>
  database.query.invoices.findFirst({
    where: eq(invoices.id, invoiceId),
    with: { lineItems: true }
  })

const sumLines = () =>
  database
    .select({ total: sql`sum(${lineItems.totalCents})`.mapWith(readStoredAmount) })
    .from(lineItems)

describe("an amount at the limit of what a number holds", () => {
  test("is read as it was stored, in a row, through a relation and in a sum", async () => {
    const [row] = await readInvoice()
    const related = await readInvoiceWithLines()
    const [sum] = await sumLines()

    expect(row?.totalCents).toBe(LARGEST)
    expect(related?.lineItems[0]?.totalCents).toBe(LARGEST)
    expect(sum?.total).toBe(LARGEST)
  })

  test("fails the read of its row when it is past the limit", async () => {
    await storeUnreadableAmount(invoices.totalCents, invoiceId)

    await expect(readInvoice()).rejects.toThrow(StoredAmountError)
  })

  test("fails the read of the row it is related to when it is past the limit", async () => {
    await storeUnreadableAmount(lineItems.totalCents, lineId)

    await expect(readInvoiceWithLines()).rejects.toThrow(StoredAmountError)
  })

  test("fails a sum that passes the limit when no amount in it does", async () => {
    await makeLineItem({ invoiceId, position: 1, totalCents: 1 })

    await expect(sumLines()).rejects.toThrow(StoredAmountError)
  })

  test("is not written when it is past the limit", async () => {
    const write = database
      .update(invoices)
      .set({ totalCents: LARGEST + 1 })
      .where(eq(invoices.id, invoiceId))

    await expect(write).rejects.toThrow("safe integer")
    expect(await readInvoice()).toEqual([expect.objectContaining({ totalCents: LARGEST })])
  })
})
