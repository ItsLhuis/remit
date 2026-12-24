import { describe, expect, test } from "vitest"

import { UnsafeAmountError } from "@remit/core"

import { toStoredAmount } from "@/tests/support/storedAmount"

import {
  calculateProposalLineTotals,
  calculateProposalTotal,
  type ProposalDiscount,
  type ProposalLineItemInput
} from "../calculateProposalTotal"

function makeLine(overrides?: Partial<ProposalLineItemInput>): ProposalLineItemInput {
  return {
    quantity: "1",
    unitPrice: "100.00",
    discount: null,
    taxPercentage: "0",
    ...overrides
  }
}

describe("calculateProposalTotal", () => {
  test("returns zeroes when no line items are provided", () => {
    const result = calculateProposalTotal([], "EUR")

    expect(result).toEqual({
      subtotalCents: 0,
      discountAmountTotalCents: 0,
      taxAmountCents: 0,
      totalCents: 0
    })
  })

  test("multiplies quantity by unit price when there is no discount or tax", () => {
    const result = calculateProposalTotal([makeLine({ quantity: "3", unitPrice: "125.00" })], "EUR")

    expect(result).toEqual({
      subtotalCents: 37500,
      discountAmountTotalCents: 0,
      taxAmountCents: 0,
      totalCents: 37500
    })
  })

  test("rounds a fractional quantity to the nearest cent", () => {
    const result = calculateProposalTotal(
      [makeLine({ quantity: "2.5", unitPrice: "33.33" })],
      "EUR"
    )

    expect(result.subtotalCents).toBe(8333)
  })

  test("applies a line percentage discount before tax", () => {
    const result = calculateProposalTotal(
      [
        makeLine({
          unitPrice: "100.00",
          discount: { type: "percentage", percentage: "10" },
          taxPercentage: "23"
        })
      ],
      "EUR"
    )

    expect(result).toEqual({
      subtotalCents: 10000,
      discountAmountTotalCents: 1000,
      taxAmountCents: 2070,
      totalCents: 11070
    })
  })

  test("clamps a fixed line discount to the line gross", () => {
    const result = calculateProposalTotal(
      [makeLine({ unitPrice: "50.00", discount: { type: "fixed", amountCents: 9000 } })],
      "EUR"
    )

    expect(result).toEqual({
      subtotalCents: 5000,
      discountAmountTotalCents: 5000,
      taxAmountCents: 0,
      totalCents: 0
    })
  })

  test("zeroes tax and total when a 100 percent document discount is applied", () => {
    const result = calculateProposalTotal(
      [makeLine({ unitPrice: "200.00", taxPercentage: "23" })],
      "EUR",
      { type: "percentage", percentage: "100" }
    )

    expect(result).toEqual({
      subtotalCents: 20000,
      discountAmountTotalCents: 20000,
      taxAmountCents: 0,
      totalCents: 0
    })
  })

  test("clamps a fixed document discount to the post-line-discount net", () => {
    const result = calculateProposalTotal(
      [makeLine({ unitPrice: "100.00", discount: { type: "percentage", percentage: "50" } })],
      "EUR",
      { type: "fixed", amountCents: 999999 }
    )

    expect(result).toEqual({
      subtotalCents: 10000,
      discountAmountTotalCents: 10000,
      taxAmountCents: 0,
      totalCents: 0
    })
  })

  test("compounds a document discount onto the net rather than the gross", () => {
    const result = calculateProposalTotal(
      [makeLine({ unitPrice: "100.00", discount: { type: "percentage", percentage: "10" } })],
      "EUR",
      { type: "percentage", percentage: "10" }
    )

    expect(result.discountAmountTotalCents).toBe(1900)
    expect(result.totalCents).toBe(8100)
  })

  test("taxes each rate on its share of the document discount when rates are mixed", () => {
    const result = calculateProposalTotal(
      [
        makeLine({ unitPrice: "100.00", taxPercentage: "23" }),
        makeLine({ unitPrice: "100.00", taxPercentage: "6" })
      ],
      "EUR",
      { type: "percentage", percentage: "50" }
    )

    expect(result).toEqual({
      subtotalCents: 20000,
      discountAmountTotalCents: 10000,
      taxAmountCents: 1450,
      totalCents: 11450
    })
  })

  test("distributes an indivisible document discount so the parts sum to the whole", () => {
    const lines = [
      makeLine({ unitPrice: "10.00", taxPercentage: "10" }),
      makeLine({ unitPrice: "10.00", taxPercentage: "10" }),
      makeLine({ unitPrice: "10.00", taxPercentage: "10" })
    ]

    const result = calculateProposalTotal(lines, "EUR", { type: "fixed", amountCents: 100 })
    const lineTotals = calculateProposalLineTotals(lines, "EUR", {
      type: "fixed",
      amountCents: 100
    })

    expect(result.discountAmountTotalCents).toBe(100)
    expect(lineTotals.reduce((total, line) => total + line.totalCents, 0)).toBe(result.totalCents)
  })

  test("ignores tax entirely when every line is untaxed", () => {
    const result = calculateProposalTotal(
      [makeLine({ unitPrice: "49.99" }), makeLine({ unitPrice: "0.01" })],
      "EUR"
    )

    expect(result.taxAmountCents).toBe(0)
    expect(result.totalCents).toBe(5000)
  })

  // 0.29 × 0.50 is 0.145, which is 0.14499999999999998 as floats.
  test("rounds an exact half cent up", () => {
    const result = calculateProposalTotal(
      [makeLine({ quantity: "0.29", unitPrice: "0.50" })],
      "EUR"
    )

    expect(result.totalCents).toBe(15)
  })

  // 15.00 at 5.1 % is 0.765, which is 0.7649999999999999 as floats.
  test("rounds a tax of an exact half cent up", () => {
    const result = calculateProposalTotal(
      [makeLine({ unitPrice: "15.00", taxPercentage: "5.1" })],
      "EUR"
    )

    expect(result.taxAmountCents).toBe(77)
  })

  test.each<{ level: string; line: ProposalDiscount | null; document: ProposalDiscount | null }>([
    { level: "line", line: { type: "percentage", percentage: "5.1" }, document: null },
    { level: "document", line: null, document: { type: "percentage", percentage: "5.1" } }
  ])("rounds a $level discount of an exact half cent up", ({ line, document }) => {
    const result = calculateProposalTotal(
      [makeLine({ unitPrice: "15.00", discount: line })],
      "EUR",
      document
    )

    expect(result.discountAmountTotalCents).toBe(77)
  })

  test("reads the padded text of the numeric columns", () => {
    const result = calculateProposalTotal(
      [
        makeLine({
          quantity: "2.00",
          discount: { type: "percentage", percentage: "10.00" },
          taxPercentage: "23.00"
        })
      ],
      "EUR"
    )

    expect(result).toEqual({
      subtotalCents: 20000,
      discountAmountTotalCents: 2000,
      taxAmountCents: 4140,
      totalCents: 22140
    })
  })

  test("takes nothing off a free document that has a fixed discount", () => {
    const result = calculateProposalTotal(
      [makeLine({ unitPrice: "0.00" }), makeLine({ unitPrice: "0.00", taxPercentage: "23" })],
      "EUR",
      { type: "fixed", amountCents: 5000 }
    )

    expect(result).toEqual({
      subtotalCents: 0,
      discountAmountTotalCents: 0,
      taxAmountCents: 0,
      totalCents: 0
    })
  })

  test("takes nothing off lines whose own discounts already make them free", () => {
    const result = calculateProposalTotal(
      [makeLine({ discount: { type: "percentage", percentage: "100" } })],
      "EUR",
      { type: "fixed", amountCents: 5000 }
    )

    expect(result.discountAmountTotalCents).toBe(10000)
    expect(result.totalCents).toBe(0)
  })

  // The largest amount is 90,071,992,547,409.91.
  test.each<{ part: string; lineItems: ProposalLineItemInput[]; discount?: ProposalDiscount }>([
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
  ])("refuses a proposal when $part is too large to hold", ({ lineItems, discount }) => {
    expect(() => calculateProposalTotal(lineItems, "EUR", discount)).toThrow(UnsafeAmountError)
    expect(() => calculateProposalLineTotals(lineItems, "EUR", discount)).toThrow(UnsafeAmountError)
  })

  test("prices the largest amount that can be held", () => {
    const result = calculateProposalTotal([makeLine({ unitPrice: "90071992547409.91" })], "EUR")

    expect(result.totalCents).toBe(9007199254740991)
  })
})

describe("calculateProposalLineTotals", () => {
  test("returns one entry per line item", () => {
    expect(calculateProposalLineTotals([makeLine(), makeLine()], "EUR")).toHaveLength(2)
  })

  test("sums to the proposal total when no document discount is present", () => {
    const lines = [
      makeLine({ quantity: "2", unitPrice: "73.50", taxPercentage: "23" }),
      makeLine({ unitPrice: "40.00", taxPercentage: "6" })
    ]

    const lineTotals = calculateProposalLineTotals(lines, "EUR")

    expect(lineTotals.reduce((total, line) => total + line.totalCents, 0)).toBe(
      calculateProposalTotal(lines, "EUR").totalCents
    )
  })

  test("records the line subtotal net of its own discount", () => {
    const lineTotals = calculateProposalLineTotals(
      [makeLine({ unitPrice: "100.00", discount: { type: "fixed", amountCents: 2500 } })],
      "EUR"
    )

    expect(lineTotals[0]?.subtotalCents).toBe(7500)
  })

  test("hands the rounding remainder to the earlier line on a tie", () => {
    const lines = [makeLine({ unitPrice: "1.00" }), makeLine({ unitPrice: "1.00" })]

    const lineTotals = calculateProposalLineTotals(lines, "EUR", { type: "fixed", amountCents: 1 })

    expect(lineTotals.map((line) => line.totalCents)).toEqual([99, 100])
  })

  // Each share is the discount times the line over the lines' 120.00: 2.08⅓, 2.08⅓ and 20.83⅓. The
  // three drop the same third of a cent, so the cent left over goes to the first line. As floats
  // the last share drops the most and takes it: 2.08, 2.08 and 20.84, and 0.01 more tax.
  test("splits a document discount by exact remainders", () => {
    const lines = [
      makeLine({ unitPrice: "10.00", taxPercentage: "6" }),
      makeLine({ unitPrice: "10.00", taxPercentage: "0" }),
      makeLine({ unitPrice: "100.00", taxPercentage: "23" })
    ]
    const discount = { type: "fixed", amountCents: 2500 } as const

    const lineTotals = calculateProposalLineTotals(lines, "EUR", discount)
    const result = calculateProposalTotal(lines, "EUR", discount)

    expect(lineTotals).toEqual([
      { subtotalCents: 1000, taxAmountCents: 47, totalCents: 838 },
      { subtotalCents: 1000, taxAmountCents: 0, totalCents: 792 },
      { subtotalCents: 10000, taxAmountCents: 1821, totalCents: 9738 }
    ])
    expect(result).toEqual({
      subtotalCents: 12000,
      discountAmountTotalCents: 2500,
      taxAmountCents: 1868,
      totalCents: 11368
    })
  })
})

// Every step lands on a whole minor unit of the currency, so the amounts are the same numbers
// whatever scale they are stored at.
describe("currencies whose decimals are not two", () => {
  test("prices a proposal in yen whose lines add up to its total", () => {
    const yen = (typed: string) => toStoredAmount(typed, "JPY")

    const lines = [
      makeLine({ quantity: "3", unitPrice: "500", taxPercentage: "10" }),
      makeLine({
        quantity: "2",
        unitPrice: "1250",
        discount: { type: "fixed", amountCents: yen("500") },
        taxPercentage: "8"
      })
    ]
    const discount = { type: "percentage", percentage: "10" } as const

    const lineTotals = calculateProposalLineTotals(lines, "JPY", discount)
    const result = calculateProposalTotal(lines, "JPY", discount)

    expect(lineTotals).toEqual([
      { subtotalCents: yen("1500"), taxAmountCents: yen("135"), totalCents: yen("1485") },
      { subtotalCents: yen("2000"), taxAmountCents: yen("144"), totalCents: yen("1944") }
    ])
    expect(result).toEqual({
      subtotalCents: yen("4000"),
      discountAmountTotalCents: yen("850"),
      taxAmountCents: yen("279"),
      totalCents: yen("3429")
    })
    expect(lineTotals.reduce((total, line) => total + line.totalCents, 0)).toBe(result.totalCents)
  })

  test("prices a proposal in Kuwaiti dinar whose lines add up to its total", () => {
    const dinar = (typed: string) => toStoredAmount(typed, "KWD")

    const lines = [
      makeLine({ quantity: "4", unitPrice: "1.250", taxPercentage: "10" }),
      makeLine({
        quantity: "1.5",
        unitPrice: "3.000",
        discount: { type: "fixed", amountCents: dinar("0.500") }
      })
    ]
    const discount = { type: "percentage", percentage: "10" } as const

    const lineTotals = calculateProposalLineTotals(lines, "KWD", discount)
    const result = calculateProposalTotal(lines, "KWD", discount)

    expect(lineTotals).toEqual([
      { subtotalCents: dinar("5.000"), taxAmountCents: dinar("0.450"), totalCents: dinar("4.950") },
      { subtotalCents: dinar("4.000"), taxAmountCents: dinar("0"), totalCents: dinar("3.600") }
    ])
    expect(result).toEqual({
      subtotalCents: dinar("9.500"),
      discountAmountTotalCents: dinar("1.400"),
      taxAmountCents: dinar("0.450"),
      totalCents: dinar("8.550")
    })
    expect(lineTotals.reduce((total, line) => total + line.totalCents, 0)).toBe(result.totalCents)
  })
})
