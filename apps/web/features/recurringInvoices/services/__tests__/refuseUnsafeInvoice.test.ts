import { describe, expect, test } from "vitest"

import { UnsafeAmountError } from "@remit/core"

import { type RecurringInvoiceBlueprintLine } from "../../schemas"
import { refuseUnsafeInvoice } from "../refuseUnsafeInvoice"

const makeLine = (
  overrides: Partial<RecurringInvoiceBlueprintLine> = {}
): RecurringInvoiceBlueprintLine => ({
  description: "Retainer",
  unit: null,
  quantity: "1",
  unitPrice: "0",
  taxRateId: null,
  taxPercentage: "0",
  discountType: null,
  discountPercentage: null,
  discountAmountCents: null,
  ...overrides
})

describe("the lines of a schedule", () => {
  test.each([
    { part: "the largest line", lines: [makeLine({ unitPrice: "90071992547409.91" })] },
    {
      part: "a line whose discount leaves room for its tax",
      lines: [
        makeLine({
          unitPrice: "90071992547409.91",
          taxPercentage: "100",
          discountType: "percentage",
          discountPercentage: "50.1"
        })
      ]
    }
  ])("accepts $part", ({ lines }) => {
    expect(() =>
      refuseUnsafeInvoice(lines, { currency: "EUR", overageRateCents: null })
    ).not.toThrow()
  })

  test.each([
    { part: "a line", lines: [makeLine({ quantity: "2", unitPrice: "45035996273704.96" })] },
    {
      part: "the sum of two lines",
      lines: [makeLine({ unitPrice: "90071992547409.91" }), makeLine({ unitPrice: "0.01" })]
    },
    {
      part: "the tax",
      lines: [makeLine({ unitPrice: "90071992547409.91", taxPercentage: "0.000001" })]
    },
    {
      part: "a fixed discount",
      lines: [makeLine({ discountType: "fixed", discountAmountCents: 9_007_199_254_740_992 })]
    }
  ])("refuses a schedule when $part is too large to hold", ({ lines }) => {
    expect(() => refuseUnsafeInvoice(lines, { currency: "EUR", overageRateCents: null })).toThrow(
      UnsafeAmountError
    )
  })
})

// A year is 8,760 hours, and 8,760 × 10,282,190,930.06 is 90,071,992,547,325.60, which leaves 84.31
// to the largest amount. A cent more an hour adds 87.60.
describe("the overage of a retainer", () => {
  test("accepts a rate at which a year of hours fits", () => {
    expect(() =>
      refuseUnsafeInvoice([makeLine()], { currency: "EUR", overageRateCents: 1_028_219_093_006 })
    ).not.toThrow()
  })

  test.each([
    { part: "a year of hours", overageRateCents: 1_028_219_093_007, unitPrice: "0" },
    {
      part: "a year of hours with the lines",
      overageRateCents: 1_028_219_093_006,
      unitPrice: "84.32"
    },
    { part: "the rate", overageRateCents: 9_007_199_254_740_992, unitPrice: "0" },
    { part: "the rate, past any number,", overageRateCents: Infinity, unitPrice: "0" }
  ])("refuses a rate when $part is too large to hold", ({ overageRateCents, unitPrice }) => {
    expect(() =>
      refuseUnsafeInvoice([makeLine({ unitPrice })], { currency: "EUR", overageRateCents })
    ).toThrow(UnsafeAmountError)
  })
})
