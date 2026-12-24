import { expect, test } from "vitest"

import { UnsafeAmountError } from "@remit/core"

import { calculateDisplayedRebillableCents, calculateRebillableCents } from "../expenseRebilling"

test("returns nothing for an expense the freelancer absorbs", () => {
  const result = calculateRebillableCents({
    amountCents: 12_000,
    rebillable: false,
    markupPercentage: "50"
  })

  expect(result).toBe(0)
})

test("rebills at cost when no markup is set", () => {
  const result = calculateRebillableCents({
    amountCents: 12_000,
    rebillable: true,
    markupPercentage: null
  })

  expect(result).toBe(12_000)
})

test("applies a whole-percent markup", () => {
  const result = calculateRebillableCents({
    amountCents: 10_000,
    rebillable: true,
    markupPercentage: "15"
  })

  expect(result).toBe(11_500)
})

test("rounds a fractional cent to the nearest whole cent", () => {
  const result = calculateRebillableCents({
    amountCents: 1000,
    rebillable: true,
    markupPercentage: "33.33"
  })

  expect(result).toBe(1333)
})

test("leaves the amount unchanged at a zero markup", () => {
  const result = calculateRebillableCents({
    amountCents: 8250,
    rebillable: true,
    markupPercentage: "0"
  })

  expect(result).toBe(8250)
})

test("applies the maximum markup the schema allows", () => {
  const result = calculateRebillableCents({
    amountCents: 1000,
    rebillable: true,
    markupPercentage: "1000"
  })

  expect(result).toBe(11_000)
})

test("returns a whole number of cents for every markup it accepts", () => {
  const results = ["7.5", "12.34", "99.99", "0.01"].map((markupPercentage) =>
    calculateRebillableCents({ amountCents: 3333, rebillable: true, markupPercentage })
  )

  expect(results.every(Number.isInteger)).toBe(true)
})

// 0.90 with 15 % on top is 1.035, and 27.50 with 1.4 % on top is 27.885. Floats lose the half cent
// of one or of the other, depending on whether they multiply the total or the markup alone.
test.each([
  { amountCents: 90, markupPercentage: "15", expected: 104 },
  { amountCents: 2750, markupPercentage: "1.4", expected: 2789 }
])("rounds an exact half cent up for a markup of $markupPercentage %", (expense) => {
  const result = calculateRebillableCents({ ...expense, rebillable: true })

  expect(result).toBe(expense.expected)
})

test("reads a markup padded as its column returns it", () => {
  const result = calculateRebillableCents({
    amountCents: 10_000,
    rebillable: true,
    markupPercentage: "12.50"
  })

  expect(result).toBe(11_250)
})

test("refuses a marked-up amount too large to hold, which is shown as zero", () => {
  const expense = {
    amountCents: 9_007_199_254_740_991,
    rebillable: true,
    markupPercentage: "10"
  }

  expect(() => calculateRebillableCents(expense)).toThrow(UnsafeAmountError)
  expect(calculateDisplayedRebillableCents(expense)).toBe(0)
})
