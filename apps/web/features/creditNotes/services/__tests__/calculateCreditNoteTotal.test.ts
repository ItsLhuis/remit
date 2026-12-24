import { describe, expect, test } from "vitest"

import { UnsafeAmountError } from "@remit/core"

import { toStoredAmount } from "@/tests/support/storedAmount"

import {
  calculateCreditNoteLineTotals,
  calculateCreditNoteTotal,
  type CreditNoteLineItemInput
} from "../calculateCreditNoteTotal"

function makeLine(overrides?: Partial<CreditNoteLineItemInput>): CreditNoteLineItemInput {
  return {
    quantity: "1",
    unitPrice: "100.00",
    discount: null,
    taxPercentage: "0",
    ...overrides
  }
}

describe("calculateCreditNoteTotal", () => {
  test("returns zeroes when there are no line items", () => {
    const totals = calculateCreditNoteTotal([], "EUR")

    expect(totals).toEqual({ subtotalCents: 0, taxAmountCents: 0, totalCents: 0 })
  })

  test("multiplies quantity by unit price into the subtotal", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ quantity: "3", unitPrice: "250.00" })],
      "EUR"
    )

    expect(totals.subtotalCents).toBe(75000)
    expect(totals.totalCents).toBe(75000)
  })

  test("rounds a fractional quantity to whole cents rather than carrying a float", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ quantity: "1.5", unitPrice: "33.33" })],
      "EUR"
    )

    expect(totals.subtotalCents).toBe(5000)
  })

  test("returns a zero total when the unit price is zero", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ unitPrice: "0.00", taxPercentage: "23" })],
      "EUR"
    )

    expect(totals).toEqual({ subtotalCents: 0, taxAmountCents: 0, totalCents: 0 })
  })

  test("reduces the line by a percentage discount before tax is applied", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ discount: { type: "percentage", percentage: "10" }, taxPercentage: "20" })],
      "EUR"
    )

    expect(totals.subtotalCents).toBe(9000)
    expect(totals.taxAmountCents).toBe(1800)
    expect(totals.totalCents).toBe(10800)
  })

  test("rounds a percentage discount that lands between cents", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ unitPrice: "33.33", discount: { type: "percentage", percentage: "33.33" } })],
      "EUR"
    )

    expect(totals.subtotalCents).toBe(3333 - 1111)
  })

  test("caps a fixed discount at the line gross so the line never inverts", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ unitPrice: "50.00", discount: { type: "fixed", amountCents: 9000 } })],
      "EUR"
    )

    expect(totals.subtotalCents).toBe(0)
    expect(totals.totalCents).toBe(0)
  })

  test("taxes each line at its own snapshot rate when the rates differ", () => {
    const totals = calculateCreditNoteTotal(
      [
        makeLine({ unitPrice: "100.00", taxPercentage: "23" }),
        makeLine({ unitPrice: "100.00", taxPercentage: "6" })
      ],
      "EUR"
    )

    expect(totals.subtotalCents).toBe(20000)
    expect(totals.taxAmountCents).toBe(2300 + 600)
    expect(totals.totalCents).toBe(22900)
  })

  test("rounds tax per line rather than once over the summed base", () => {
    const totals = calculateCreditNoteTotal(
      [
        makeLine({ unitPrice: "10.05", taxPercentage: "5" }),
        makeLine({ unitPrice: "10.05", taxPercentage: "5" })
      ],
      "EUR"
    )

    expect(totals.taxAmountCents).toBe(50 + 50)
  })

  test("keeps the total equal to subtotal plus tax, the identity the stored columns encode", () => {
    const totals = calculateCreditNoteTotal(
      [
        makeLine({ quantity: "2", unitPrice: "49.99", taxPercentage: "23" }),
        makeLine({ unitPrice: "12.34", discount: { type: "fixed", amountCents: 200 } })
      ],
      "EUR"
    )

    expect(totals.totalCents).toBe(totals.subtotalCents + totals.taxAmountCents)
  })

  test("never produces a negative component, which chk_credit_notes_totals forbids", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ discount: { type: "percentage", percentage: "100" }, taxPercentage: "23" })],
      "EUR"
    )

    expect(totals.subtotalCents).toBeGreaterThanOrEqual(0)
    expect(totals.taxAmountCents).toBeGreaterThanOrEqual(0)
    expect(totals.totalCents).toBeGreaterThanOrEqual(0)
  })

  // 0.29 × 0.50 is 0.145, which is 0.14499999999999998 as floats.
  test("rounds an exact half cent up", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ quantity: "0.29", unitPrice: "0.50" })],
      "EUR"
    )

    expect(totals.totalCents).toBe(15)
  })

  // 15.00 at 5.1 % is 0.765, which is 0.7649999999999999 as floats.
  test("rounds a tax of an exact half cent up", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ unitPrice: "15.00", taxPercentage: "5.1" })],
      "EUR"
    )

    expect(totals.taxAmountCents).toBe(77)
  })

  test("rounds a discount of an exact half cent up", () => {
    const totals = calculateCreditNoteTotal(
      [makeLine({ unitPrice: "15.00", discount: { type: "percentage", percentage: "5.1" } })],
      "EUR"
    )

    expect(totals.subtotalCents).toBe(1423)
  })

  test("reads the padded text of the numeric columns", () => {
    const totals = calculateCreditNoteTotal(
      [
        makeLine({
          quantity: "2.00",
          discount: { type: "percentage", percentage: "10.00" },
          taxPercentage: "23.00"
        })
      ],
      "EUR"
    )

    expect(totals).toEqual({ subtotalCents: 18000, taxAmountCents: 4140, totalCents: 22140 })
  })

  // The largest amount is 90,071,992,547,409.91.
  test.each<{ part: string; lineItems: CreditNoteLineItemInput[] }>([
    {
      part: "a line",
      lineItems: [makeLine({ quantity: "2", unitPrice: "90071992547409.91" })]
    },
    {
      part: "the sum of the lines",
      lineItems: [makeLine({ unitPrice: "90071992547409.91" }), makeLine({ unitPrice: "0.01" })]
    },
    {
      part: "the total alone, once the tax is added",
      lineItems: [makeLine({ unitPrice: "90071992547409.00", taxPercentage: "23" })]
    },
    {
      part: "a fixed discount",
      lineItems: [makeLine({ discount: { type: "fixed", amountCents: 9007199254740992 } })]
    }
  ])("refuses a credit note when $part is too large to hold", ({ lineItems }) => {
    expect(() => calculateCreditNoteTotal(lineItems, "EUR")).toThrow(UnsafeAmountError)
    expect(() => calculateCreditNoteLineTotals(lineItems, "EUR")).toThrow(UnsafeAmountError)
  })

  test("prices the largest amount that can be held", () => {
    const totals = calculateCreditNoteTotal([makeLine({ unitPrice: "90071992547409.91" })], "EUR")

    expect(totals.totalCents).toBe(9007199254740991)
  })
})

describe("calculateCreditNoteLineTotals", () => {
  test("returns one entry per line item in input order", () => {
    const lines = calculateCreditNoteLineTotals(
      [makeLine({ unitPrice: "1.00" }), makeLine({ unitPrice: "2.00" })],
      "EUR"
    )

    expect(lines.map((line) => line.subtotalCents)).toEqual([100, 200])
  })

  test("sums its line totals to the document total", () => {
    const lineItems = [
      makeLine({ quantity: "3", unitPrice: "19.99", taxPercentage: "23" }),
      makeLine({ unitPrice: "50.00", discount: { type: "percentage", percentage: "15" } })
    ]

    const lines = calculateCreditNoteLineTotals(lineItems, "EUR")

    expect(lines.reduce((total, line) => total + line.totalCents, 0)).toBe(
      calculateCreditNoteTotal(lineItems, "EUR").totalCents
    )
  })

  test("returns an empty list when there are no line items", () => {
    expect(calculateCreditNoteLineTotals([], "EUR")).toEqual([])
  })
})

// Every step lands on a whole minor unit of the currency, so the amounts are the same numbers
// whatever scale they are stored at.
describe("currencies whose decimals are not two", () => {
  test("prices a credit note in yen whose lines add up to its total", () => {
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

    const lines = calculateCreditNoteLineTotals(lineItems, "JPY")
    const totals = calculateCreditNoteTotal(lineItems, "JPY")

    expect(lines).toEqual([
      { subtotalCents: yen("1500"), taxAmountCents: yen("150"), totalCents: yen("1650") },
      { subtotalCents: yen("2000"), taxAmountCents: yen("160"), totalCents: yen("2160") }
    ])
    expect(totals).toEqual({
      subtotalCents: yen("3500"),
      taxAmountCents: yen("310"),
      totalCents: yen("3810")
    })
    expect(lines.reduce((total, line) => total + line.totalCents, 0)).toBe(totals.totalCents)
  })

  test("prices a credit note in Kuwaiti dinar whose lines add up to its total", () => {
    const dinar = (typed: string) => toStoredAmount(typed, "KWD")

    const lineItems = [
      makeLine({ quantity: "4", unitPrice: "1.250", taxPercentage: "10" }),
      makeLine({
        quantity: "1.5",
        unitPrice: "3.000",
        discount: { type: "fixed", amountCents: dinar("0.500") }
      })
    ]

    const lines = calculateCreditNoteLineTotals(lineItems, "KWD")
    const totals = calculateCreditNoteTotal(lineItems, "KWD")

    expect(lines).toEqual([
      { subtotalCents: dinar("5.000"), taxAmountCents: dinar("0.500"), totalCents: dinar("5.500") },
      { subtotalCents: dinar("4.000"), taxAmountCents: dinar("0"), totalCents: dinar("4.000") }
    ])
    expect(totals).toEqual({
      subtotalCents: dinar("9.000"),
      taxAmountCents: dinar("0.500"),
      totalCents: dinar("9.500")
    })
    expect(lines.reduce((total, line) => total + line.totalCents, 0)).toBe(totals.totalCents)
  })
})
