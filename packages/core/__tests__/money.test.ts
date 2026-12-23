import { describe, expect, test } from "vitest"

import {
  allocateAmount,
  calculatePercentage,
  formatCentsForInput,
  isValidAmount,
  parseAmountToCents,
  priceLine,
  prorateAmount,
  toSafeAmount
} from "../money"

describe("parseAmountToCents", () => {
  test("converts a whole-number amount to cents", () => {
    const result = parseAmountToCents("1500")

    expect(result).toBe(150000)
  })

  test("converts a two-decimal amount without floating-point drift", () => {
    const result = parseAmountToCents("1500.55")

    expect(result).toBe(150055)
  })

  test("pads a single-decimal amount to two fractional digits", () => {
    const result = parseAmountToCents("1500.5")

    expect(result).toBe(150050)
  })

  test("preserves a leading-zero fractional amount", () => {
    const result = parseAmountToCents("0.05")

    expect(result).toBe(5)
  })

  test("returns null for an empty string", () => {
    const result = parseAmountToCents("  ")

    expect(result).toBeNull()
  })

  test("returns null when the value is not a plain non-negative amount", () => {
    expect(parseAmountToCents("-5")).toBeNull()
    expect(parseAmountToCents("1,500")).toBeNull()
    expect(parseAmountToCents("1500.555")).toBeNull()
    expect(parseAmountToCents("abc")).toBeNull()
  })
})

describe("isValidAmount", () => {
  test("treats an empty value as valid because amounts are optional", () => {
    expect(isValidAmount("")).toBe(true)
  })

  test("rejects values that are not non-negative decimals", () => {
    expect(isValidAmount("1500.55")).toBe(true)
    expect(isValidAmount("-1")).toBe(false)
    expect(isValidAmount("1.234")).toBe(false)
  })
})

describe("formatCentsForInput", () => {
  test("formats cents as a two-decimal major-unit string", () => {
    expect(formatCentsForInput(150000)).toBe("1500.00")
    expect(formatCentsForInput(5)).toBe("0.05")
  })

  test("returns an empty string when there is no value", () => {
    expect(formatCentsForInput(null)).toBe("")
  })
})

describe("toSafeAmount", () => {
  test("returns the integer whichever type carries it", () => {
    expect(toSafeAmount(1500n)).toBe(1500)
    expect(toSafeAmount("1500")).toBe(1500)
    expect(toSafeAmount("-1500")).toBe(-1500)
    expect(toSafeAmount(1500)).toBe(1500)
  })

  test("accepts the limits of the safe range and throws beyond them", () => {
    expect(toSafeAmount(9007199254740991n)).toBe(9007199254740991)
    expect(toSafeAmount("-9007199254740991")).toBe(-9007199254740991)
    expect(() => toSafeAmount(9007199254740992n)).toThrow("safe integer")
    expect(() => toSafeAmount(-9007199254740992n)).toThrow("safe integer")
    expect(() => toSafeAmount("9007199254740993")).toThrow("safe integer")
    expect(() => toSafeAmount(2 ** 53)).toThrow("safe integer")
  })

  test("throws when the value is not an integer", () => {
    expect(() => toSafeAmount("")).toThrow("safe integer")
    expect(() => toSafeAmount("12.50")).toThrow("safe integer")
    expect(() => toSafeAmount(12.5)).toThrow("safe integer")
    expect(() => toSafeAmount(Number.NaN)).toThrow("safe integer")
  })
})

describe("priceLine", () => {
  test("rounds an exact half cent away from zero", () => {
    expect(priceLine({ quantity: "0.29", unitPrice: "0.50" }, 2)).toBe(15)
  })

  test("returns the amount at the given number of digits", () => {
    expect(priceLine({ quantity: "3", unitPrice: "500" }, 0)).toBe(1500)
    expect(priceLine({ quantity: "1.5", unitPrice: "333" }, 0)).toBe(500)
    expect(priceLine({ quantity: "2", unitPrice: "19.99" }, 2)).toBe(3998)
    expect(priceLine({ quantity: "1", unitPrice: "1.2345" }, 3)).toBe(1235)
  })

  test("prices a unit below one minor unit", () => {
    expect(priceLine({ quantity: "10000", unitPrice: "0.0042" }, 2)).toBe(4200)
    expect(priceLine({ quantity: "1", unitPrice: "0.0042" }, 2)).toBe(0)
  })

  test("reads values padded with trailing zeros", () => {
    expect(priceLine({ quantity: "2.000000", unitPrice: "95.0000000000" }, 2)).toBe(19000)
  })

  test("uses all six decimals of a quantity and all ten of a unit price", () => {
    expect(priceLine({ quantity: "0.000001", unitPrice: "5000.0000000000" }, 2)).toBe(1)
    expect(priceLine({ quantity: "0.000001", unitPrice: "4999.9999999999" }, 2)).toBe(0)
  })

  test("throws when the amount is beyond the safe integer range", () => {
    expect(priceLine({ quantity: "1", unitPrice: "90071992547409.91" }, 2)).toBe(9007199254740991)
    expect(() => priceLine({ quantity: "1", unitPrice: "90071992547409.92" }, 2)).toThrow(
      "safe integer"
    )
  })

  test("throws when a value is malformed", () => {
    expect(() => priceLine({ quantity: "1e3", unitPrice: "1.00" }, 2)).toThrow("decimal")
    expect(() => priceLine({ quantity: "1", unitPrice: "1,50" }, 2)).toThrow("decimal")
    expect(() => priceLine({ quantity: "", unitPrice: "1.00" }, 2)).toThrow("decimal")
  })

  test("throws when a quantity has over six decimals or a unit price over ten", () => {
    expect(() => priceLine({ quantity: "1.0000001", unitPrice: "1.00" }, 2)).toThrow("decimal")
    expect(() => priceLine({ quantity: "1", unitPrice: "1.00000000001" }, 2)).toThrow("decimal")
  })
})

describe("calculatePercentage", () => {
  test("rounds once to a whole minor unit", () => {
    expect(calculatePercentage(1000, "23")).toBe(230)
    expect(calculatePercentage(1000, "33.33")).toBe(333)
    expect(calculatePercentage(1000, "0")).toBe(0)
  })

  test("rounds an exact half away from zero on both sides", () => {
    expect(calculatePercentage(375, "9.2")).toBe(35)
    expect(calculatePercentage(-375, "9.2")).toBe(-35)
  })

  test("uses all six decimals of a percentage", () => {
    expect(calculatePercentage(50000000, "0.000001")).toBe(1)
    expect(calculatePercentage(49999999, "0.000001")).toBe(0)
  })

  test("throws when the percentage is malformed or has more than six decimals", () => {
    expect(() => calculatePercentage(1000, "23%")).toThrow("decimal")
    expect(() => calculatePercentage(1000, "23.0000001")).toThrow("decimal")
  })

  test("throws when the amount or the result is beyond the safe integer range", () => {
    expect(() => calculatePercentage(2 ** 53, "1")).toThrow("safe integer")
    expect(() => calculatePercentage(9007199254740991, "200")).toThrow("safe integer")
  })
})

describe("prorateAmount", () => {
  test("prices seconds at an hourly rate, half a cent rounding up", () => {
    expect(prorateAmount(9500, 2934, 3600)).toBe(7743)
  })

  test("rounds an exact half away from zero on both sides", () => {
    expect(prorateAmount(5, 1, 2)).toBe(3)
    expect(prorateAmount(-5, 1, 2)).toBe(-3)
  })

  test("returns the amount for a whole ratio and zero for an empty one", () => {
    expect(prorateAmount(9500, 3600, 3600)).toBe(9500)
    expect(prorateAmount(9500, 0, 3600)).toBe(0)
  })

  test("throws when the ratio is not made of integers or divides by zero", () => {
    expect(() => prorateAmount(9500, 1.5, 3600)).toThrow(RangeError)
    expect(() => prorateAmount(9500, 1, 0)).toThrow(RangeError)
  })

  test("throws when the amount or the result is beyond the safe integer range", () => {
    expect(() => prorateAmount(2 ** 53, 0, 1)).toThrow("safe integer")
    expect(() => prorateAmount(9007199254740991, 2, 1)).toThrow("safe integer")
  })
})

describe("allocateAmount", () => {
  test("gives the leftover to the largest dropped fractions", () => {
    expect(allocateAmount(10, [1, 2, 4])).toEqual([1, 3, 6])
  })

  test("gives a tie to the earlier line", () => {
    expect(allocateAmount(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(allocateAmount(2, [5, 5, 5])).toEqual([1, 1, 0])
  })

  // The exact shares are 1/3, 1/3 and 7/3, a three-way tie. As floats the last one drops the largest
  // fraction, so a comparison of floats gives the unit to the last line.
  test("sees a tie that floats hide", () => {
    expect(allocateAmount(3, [1, 1, 7])).toEqual([1, 0, 2])
  })

  test("gives nothing to a line without weight", () => {
    expect(allocateAmount(3, [0, 5, 0])).toEqual([0, 3, 0])
  })

  test.each([
    { amount: 1, weights: [3, 3, 3, 3, 3, 3, 3] },
    { amount: 9999, weights: [1, 10, 100, 1000, 10000] },
    { amount: 12345, weights: [19999, 1, 0, 777, 4300] },
    { amount: 500, weights: [500] },
    { amount: 9007199254740991, weights: [1, 1, 1] },
    { amount: 9007199254740991, weights: [9007199254740991, 9007199254740991, 9007199254740989] }
  ])("sums to $amount over $weights", ({ amount, weights }) => {
    const shares = allocateAmount(amount, weights)

    const total = shares.reduce((sum, share) => sum + BigInt(share), 0n)

    expect(shares).toHaveLength(weights.length)
    expect(total).toBe(BigInt(amount))
  })

  test("returns zero for every line when the amount is zero", () => {
    expect(allocateAmount(0, [1, 2])).toEqual([0, 0])
    expect(allocateAmount(0, [0, 0])).toEqual([0, 0])
    expect(allocateAmount(0, [])).toEqual([])
  })

  test("throws when there is an amount and no weight to take it", () => {
    expect(() => allocateAmount(100, [0, 0])).toThrow("No weight")
    expect(() => allocateAmount(100, [])).toThrow("No weight")
  })

  test("throws when the amount or a weight is negative", () => {
    expect(() => allocateAmount(-100, [1, 1])).toThrow("negative")
    expect(() => allocateAmount(100, [2, -1])).toThrow("negative")
  })

  test("throws when the amount or a weight is not a safe integer", () => {
    expect(() => allocateAmount(1.5, [1])).toThrow("safe integer")
    expect(() => allocateAmount(1, [0.5])).toThrow("safe integer")
  })
})
