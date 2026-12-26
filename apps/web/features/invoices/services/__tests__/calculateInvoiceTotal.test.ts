import { describe, expect, test } from "vitest"

import { UnsafeAmountError } from "@remit/core"

import { toStoredAmount } from "@/tests/support/storedAmount"

import {
  calculateInvoiceLineTotals,
  calculateInvoiceTotal,
  type InvoiceDiscount,
  type InvoiceLineItemInput
} from "../calculateInvoiceTotal"

function makeLine(overrides?: Partial<InvoiceLineItemInput>): InvoiceLineItemInput {
  return {
    quantity: "1",
    unitPrice: "100.00",
    discount: null,
    taxPercentage: "0",
    ...overrides
  }
}

describe("calculateInvoiceTotal", () => {
  test("returns zeroes when there are no line items", () => {
    const totals = calculateInvoiceTotal([], "EUR")

    expect(totals).toEqual({
      subtotalCents: 0,
      discountAmountTotalCents: 0,
      taxAmountCents: 0,
      totalCents: 0
    })
  })

  test("multiplies quantity by unit price into the subtotal", () => {
    const totals = calculateInvoiceTotal([makeLine({ quantity: "3", unitPrice: "250.00" })], "EUR")

    expect(totals.subtotalCents).toBe(75000)
    expect(totals.totalCents).toBe(75000)
  })

  test("rounds a fractional quantity to whole cents rather than carrying a float", () => {
    const totals = calculateInvoiceTotal([makeLine({ quantity: "1.5", unitPrice: "33.33" })], "EUR")

    expect(totals.subtotalCents).toBe(5000)
    expect(Number.isInteger(totals.totalCents)).toBe(true)
  })

  test("applies a percentage line discount before tax", () => {
    const totals = calculateInvoiceTotal(
      [
        makeLine({
          unitPrice: "1000.00",
          discount: { type: "percentage", percentage: "10" },
          taxPercentage: "20"
        })
      ],
      "EUR"
    )

    expect(totals.discountAmountTotalCents).toBe(10000)
    expect(totals.taxAmountCents).toBe(18000)
    expect(totals.totalCents).toBe(108000)
  })

  test("never lets a fixed line discount invert the line", () => {
    const totals = calculateInvoiceTotal(
      [makeLine({ unitPrice: "50.00", discount: { type: "fixed", amountCents: 900000 } })],
      "EUR"
    )

    expect(totals.discountAmountTotalCents).toBe(5000)
    expect(totals.totalCents).toBe(0)
  })

  test("zeroes the total when a full document discount is applied", () => {
    const totals = calculateInvoiceTotal(
      [makeLine({ unitPrice: "1000.00", taxPercentage: "23" })],
      "EUR",
      { type: "percentage", percentage: "100" }
    )

    expect(totals.discountAmountTotalCents).toBe(100000)
    expect(totals.taxAmountCents).toBe(0)
    expect(totals.totalCents).toBe(0)
  })

  test("compounds a document discount onto the post-line-discount net", () => {
    const totals = calculateInvoiceTotal(
      [makeLine({ unitPrice: "1000.00", discount: { type: "percentage", percentage: "50" } })],
      "EUR",
      { type: "percentage", percentage: "50" }
    )

    expect(totals.discountAmountTotalCents).toBe(75000)
    expect(totals.totalCents).toBe(25000)
  })

  test("caps a fixed document discount at the net rather than the gross", () => {
    const totals = calculateInvoiceTotal(
      [makeLine({ unitPrice: "100.00", discount: { type: "fixed", amountCents: 4000 } })],
      "EUR",
      { type: "fixed", amountCents: 999999 }
    )

    expect(totals.discountAmountTotalCents).toBe(10000)
    expect(totals.totalCents).toBe(0)
  })

  test("taxes each line at its own rate when the rates differ", () => {
    const totals = calculateInvoiceTotal(
      [
        makeLine({ unitPrice: "1000.00", taxPercentage: "10" }),
        makeLine({ unitPrice: "1000.00", taxPercentage: "23" })
      ],
      "EUR"
    )

    expect(totals.taxAmountCents).toBe(33000)
    expect(totals.totalCents).toBe(233000)
  })

  test("spreads a document discount across mixed tax rates before taxing", () => {
    const totals = calculateInvoiceTotal(
      [
        makeLine({ unitPrice: "1000.00", taxPercentage: "10" }),
        makeLine({ unitPrice: "1000.00", taxPercentage: "23" })
      ],
      "EUR",
      { type: "percentage", percentage: "50" }
    )

    expect(totals.discountAmountTotalCents).toBe(100000)
    expect(totals.taxAmountCents).toBe(16500)
    expect(totals.totalCents).toBe(116500)
  })

  test("prefers the percentage discount when the kind says percentage", () => {
    const totals = calculateInvoiceTotal([makeLine({ unitPrice: "1000.00" })], "EUR", {
      type: "percentage",
      percentage: "25"
    })

    expect(totals.discountAmountTotalCents).toBe(25000)
  })

  test("prefers the fixed amount when the kind says fixed", () => {
    const totals = calculateInvoiceTotal([makeLine({ unitPrice: "1000.00" })], "EUR", {
      type: "fixed",
      amountCents: 25000
    })

    expect(totals.discountAmountTotalCents).toBe(25000)
  })

  // 0.29 × 0.50 is 0.145, which is 0.14499999999999998 as floats.
  test("rounds an exact half cent up", () => {
    const totals = calculateInvoiceTotal([makeLine({ quantity: "0.29", unitPrice: "0.50" })], "EUR")

    expect(totals.totalCents).toBe(15)
  })

  // 15.00 at 5.1 % is 0.765, which is 0.7649999999999999 as floats.
  test("rounds a tax of an exact half cent up", () => {
    const totals = calculateInvoiceTotal(
      [makeLine({ unitPrice: "15.00", taxPercentage: "5.1" })],
      "EUR"
    )

    expect(totals.taxAmountCents).toBe(77)
  })

  test.each<{ level: string; line: InvoiceDiscount | null; document: InvoiceDiscount | null }>([
    { level: "line", line: { type: "percentage", percentage: "5.1" }, document: null },
    { level: "document", line: null, document: { type: "percentage", percentage: "5.1" } }
  ])("rounds a $level discount of an exact half cent up", ({ line, document }) => {
    const totals = calculateInvoiceTotal(
      [makeLine({ unitPrice: "15.00", discount: line })],
      "EUR",
      document
    )

    expect(totals.discountAmountTotalCents).toBe(77)
  })

  test("reads the padded text of the numeric columns", () => {
    const totals = calculateInvoiceTotal(
      [
        makeLine({
          quantity: "2.00",
          discount: { type: "percentage", percentage: "10.00" },
          taxPercentage: "23.00"
        })
      ],
      "EUR"
    )

    expect(totals).toEqual({
      subtotalCents: 20000,
      discountAmountTotalCents: 2000,
      taxAmountCents: 4140,
      totalCents: 22140
    })
  })

  test("takes nothing off a free document that has a fixed discount", () => {
    const totals = calculateInvoiceTotal(
      [makeLine({ unitPrice: "0.00" }), makeLine({ unitPrice: "0.00", taxPercentage: "23" })],
      "EUR",
      { type: "fixed", amountCents: 5000 }
    )

    expect(totals).toEqual({
      subtotalCents: 0,
      discountAmountTotalCents: 0,
      taxAmountCents: 0,
      totalCents: 0
    })
  })

  test("takes nothing off lines whose own discounts already make them free", () => {
    const totals = calculateInvoiceTotal(
      [makeLine({ discount: { type: "percentage", percentage: "100" } })],
      "EUR",
      { type: "fixed", amountCents: 5000 }
    )

    expect(totals.discountAmountTotalCents).toBe(10000)
    expect(totals.totalCents).toBe(0)
  })

  // The largest amount is 90,071,992,547,409.91.
  test.each<{ part: string; lineItems: InvoiceLineItemInput[]; discount?: InvoiceDiscount }>([
    {
      part: "a line",
      lineItems: [makeLine({ quantity: "2", unitPrice: "90071992547409.91" })]
    },
    {
      part: "the subtotal",
      lineItems: [makeLine({ unitPrice: "90071992547409.91" }), makeLine({ unitPrice: "0.01" })]
    },
    {
      part: "the subtotal alone, before a discount brings the total down",
      lineItems: [makeLine({ unitPrice: "90071992547409.91" }), makeLine({ unitPrice: "0.01" })],
      discount: { type: "fixed", amountCents: 5000 }
    },
    {
      part: "the total alone, once the tax is added",
      lineItems: [makeLine({ unitPrice: "90071992547409.00", taxPercentage: "23" })]
    },
    {
      part: "a fixed discount",
      lineItems: [makeLine()],
      discount: { type: "fixed", amountCents: 9007199254740992 }
    }
  ])("refuses an invoice when $part is too large to hold", ({ lineItems, discount }) => {
    expect(() => calculateInvoiceTotal(lineItems, "EUR", discount)).toThrow(UnsafeAmountError)
    expect(() => calculateInvoiceLineTotals(lineItems, "EUR", discount)).toThrow(UnsafeAmountError)
  })

  test("prices the largest amount that can be held", () => {
    const totals = calculateInvoiceTotal([makeLine({ unitPrice: "90071992547409.91" })], "EUR")

    expect(totals.totalCents).toBe(9007199254740991)
  })
})

describe("calculateInvoiceLineTotals", () => {
  test("returns one entry per line item", () => {
    const lines = calculateInvoiceLineTotals([makeLine(), makeLine(), makeLine()], "EUR")

    expect(lines).toHaveLength(3)
  })

  test("sums the line totals to exactly the invoice total under a document discount", () => {
    const lineItems = [
      makeLine({ unitPrice: "333.33", taxPercentage: "10" }),
      makeLine({ unitPrice: "333.33", taxPercentage: "23" }),
      makeLine({ unitPrice: "333.34", taxPercentage: "0" })
    ]
    const discount = { type: "percentage", percentage: "33" } as const

    const totals = calculateInvoiceTotal(lineItems, "EUR", discount)
    const lines = calculateInvoiceLineTotals(lineItems, "EUR", discount)

    expect(lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(totals.totalCents)
  })

  test("hands the rounding remainder to the earlier line on a tie", () => {
    const lineItems = [makeLine({ unitPrice: "1.00" }), makeLine({ unitPrice: "1.00" })]

    const lines = calculateInvoiceLineTotals(lineItems, "EUR", { type: "fixed", amountCents: 1 })

    expect(lines[0]?.totalCents).toBe(99)
    expect(lines[1]?.totalCents).toBe(100)
  })

  // Each share is the discount times the line over the lines' 120.00: 2.08⅓, 2.08⅓ and 20.83⅓. The
  // three drop the same third of a cent, so the cent left over goes to the first line. As floats the
  // last share drops the most and takes it: 2.08, 2.08 and 20.84, and 0.01 more tax.
  test("splits a document discount by exact remainders", () => {
    const lineItems = [
      makeLine({ unitPrice: "10.00", taxPercentage: "6" }),
      makeLine({ unitPrice: "10.00", taxPercentage: "0" }),
      makeLine({ unitPrice: "100.00", taxPercentage: "23" })
    ]
    const discount = { type: "fixed", amountCents: 2500 } as const

    const lines = calculateInvoiceLineTotals(lineItems, "EUR", discount)
    const totals = calculateInvoiceTotal(lineItems, "EUR", discount)

    expect(lines).toEqual([
      { subtotalCents: 1000, taxAmountCents: 47, totalCents: 838 },
      { subtotalCents: 1000, taxAmountCents: 0, totalCents: 792 },
      { subtotalCents: 10000, taxAmountCents: 1821, totalCents: 9738 }
    ])
    expect(totals).toEqual({
      subtotalCents: 12000,
      discountAmountTotalCents: 2500,
      taxAmountCents: 1868,
      totalCents: 11368
    })
  })
})

describe("currencies whose decimals are not two", () => {
  // 10 % of 333 is 33.3.
  test("rounds the tax of each line to a whole yen", () => {
    const lineItems = [
      makeLine({ quantity: "1", unitPrice: "333", taxPercentage: "10" }),
      makeLine({ quantity: "1", unitPrice: "333", taxPercentage: "10" })
    ]

    const line = { subtotalCents: 333, taxAmountCents: 33, totalCents: 366 }

    expect(calculateInvoiceLineTotals(lineItems, "JPY")).toEqual([line, line])
    expect(calculateInvoiceTotal(lineItems, "JPY")).toMatchObject({
      subtotalCents: 666,
      taxAmountCents: 66,
      totalCents: 732
    })
  })

  test("prices an invoice in yen whose lines add up to its total", () => {
    const yen = (typed: string) => toStoredAmount(typed, "JPY")

    const lineItems = [
      makeLine({ quantity: "3", unitPrice: "500", taxPercentage: "10" }),
      makeLine({
        quantity: "2",
        unitPrice: "1250",
        discount: { type: "fixed", amountCents: yen("500") },
        taxPercentage: "8"
      })
    ]
    const discount = { type: "percentage", percentage: "10" } as const

    const lines = calculateInvoiceLineTotals(lineItems, "JPY", discount)
    const totals = calculateInvoiceTotal(lineItems, "JPY", discount)

    expect(lines).toEqual([
      { subtotalCents: yen("1500"), taxAmountCents: yen("135"), totalCents: yen("1485") },
      { subtotalCents: yen("2000"), taxAmountCents: yen("144"), totalCents: yen("1944") }
    ])
    expect(totals).toEqual({
      subtotalCents: yen("4000"),
      discountAmountTotalCents: yen("850"),
      taxAmountCents: yen("279"),
      totalCents: yen("3429")
    })
    expect(lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(totals.totalCents)
  })

  test("prices an invoice in Kuwaiti dinar whose lines add up to its total", () => {
    const dinar = (typed: string) => toStoredAmount(typed, "KWD")

    const lineItems = [
      makeLine({ quantity: "4", unitPrice: "1.250", taxPercentage: "10" }),
      makeLine({
        quantity: "1.5",
        unitPrice: "3.000",
        discount: { type: "fixed", amountCents: dinar("0.500") }
      })
    ]
    const discount = { type: "percentage", percentage: "10" } as const

    const lines = calculateInvoiceLineTotals(lineItems, "KWD", discount)
    const totals = calculateInvoiceTotal(lineItems, "KWD", discount)

    expect(lines).toEqual([
      { subtotalCents: dinar("5.000"), taxAmountCents: dinar("0.450"), totalCents: dinar("4.950") },
      { subtotalCents: dinar("4.000"), taxAmountCents: dinar("0"), totalCents: dinar("3.600") }
    ])
    expect(totals).toEqual({
      subtotalCents: dinar("9.500"),
      discountAmountTotalCents: dinar("1.400"),
      taxAmountCents: dinar("0.450"),
      totalCents: dinar("8.550")
    })
    expect(lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(totals.totalCents)
  })
})
