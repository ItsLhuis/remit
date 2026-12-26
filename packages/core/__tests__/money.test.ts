import { describe, expect, test } from "vitest"

import {
  allocateAmount,
  approximateMajorUnits,
  calculatePercentage,
  compareAmounts,
  formatCentsForFile,
  formatCentsForInput,
  formatUnitPriceForInput,
  getAmountDigits,
  isMarkup,
  isPercentage,
  isQuantity,
  isUnitPrice,
  parseAmountToCents,
  priceLine,
  prorateAmount,
  rankCurrencyTotals,
  readTypedPercentage,
  readTypedQuantity,
  readTypedUnitPrice,
  requireAmount,
  rescaleAmount,
  rescaleStoredAmount,
  toMajorUnits,
  toSafeAmount,
  UnsafeAmountError
} from "../money"

describe("getAmountDigits", () => {
  test.each([
    { currency: "EUR", digits: 2 },
    { currency: "JPY", digits: 0 },
    { currency: "UGX", digits: 0 },
    { currency: "MGA", digits: 2 },
    { currency: "KWD", digits: 3 },
    { currency: "CLF", digits: 4 },
    { currency: "BGN", digits: 2 }
  ])("stores $currency with the $digits decimals ISO 4217 gives it", ({ currency, digits }) => {
    expect(getAmountDigits(currency)).toBe(digits)
  })

  test.each(["ABC", "eur", "", "XAU", "DEM"])("throws for %j", (code) => {
    expect(() => getAmountDigits(code)).toThrow(/unknown currency|no minor unit/i)
  })
})

describe("parseAmountToCents", () => {
  // 8.20 × 100 is 819.9999999999999 as floats.
  test.each([
    { value: "1500", currency: "EUR", expected: 150000 },
    { value: "0.05", currency: "EUR", expected: 5 },
    { value: "8.20", currency: "EUR", expected: 820 },
    { value: "12.34", currency: "EUR", expected: 1234 },
    { value: " 12.3 ", currency: "EUR", expected: 1230 },
    { value: "500", currency: "JPY", expected: 500 },
    { value: "5", currency: "UGX", expected: 5 },
    { value: "7.50", currency: "MGA", expected: 750 },
    { value: "1.25", currency: "KWD", expected: 1250 },
    { value: "1.255", currency: "KWD", expected: 1255 }
  ])("stores $value in $currency", ({ value, currency, expected }) => {
    expect(parseAmountToCents(value, currency)).toBe(expected)
  })

  test.each([
    { value: "12.345", currency: "EUR" },
    { value: "12.340", currency: "EUR" },
    { value: "500.5", currency: "JPY" },
    { value: "500.00", currency: "JPY" },
    { value: "5.50", currency: "UGX" },
    { value: "7.505", currency: "MGA" },
    { value: "1.2500", currency: "KWD" }
  ])("refuses $value in $currency, which has fewer decimals", ({ value, currency }) => {
    expect(parseAmountToCents(value, currency)).toBeNull()
  })

  test.each(["", "  ", "-5", "-0", "1,500", "1e3", "abc"])("refuses %j", (value) => {
    expect(parseAmountToCents(value, "EUR")).toBeNull()
  })

  test("refuses an amount beyond the safe integer range", () => {
    expect(parseAmountToCents("90071992547409.91", "EUR")).toBe(9007199254740991)
    expect(parseAmountToCents("90071992547409.92", "EUR")).toBeNull()
  })

  test("throws when the currency is unknown or has no minor unit", () => {
    expect(() => parseAmountToCents("5", "ABC")).toThrow(/unknown currency/i)
    expect(() => parseAmountToCents("5", "XAU")).toThrow(/no minor unit/i)
  })
})

describe("isQuantity", () => {
  test.each(["1", "0.01", "2.50", "1.234567", "0.000001", "99999999999999.999999"])(
    "accepts %j",
    (value) => {
      expect(isQuantity(value)).toBe(true)
    }
  )

  test.each(["", "0", "0.000000", "-1", "1.", "1,5", "1e3", " 1"])("refuses %j", (value) => {
    expect(isQuantity(value)).toBe(false)
  })

  test("refuses more digits than are stored on either side of the point", () => {
    expect(isQuantity("1.2345678")).toBe(false)
    expect(isQuantity("2.0000000")).toBe(false)
    expect(isQuantity("100000000000000")).toBe(false)
    expect(isQuantity("9".repeat(900_000))).toBe(false)
  })
})

describe("isUnitPrice", () => {
  test.each(["0", "0.00", "95.00", "0.0042", "0.0000000001", "999999999999999999.9999999999"])(
    "accepts %j",
    (value) => {
      expect(isUnitPrice(value)).toBe(true)
    }
  )

  test.each(["", "-0.01", "12.", ".5", "1,5", "1e3", " 1"])("refuses %j", (value) => {
    expect(isUnitPrice(value)).toBe(false)
  })

  test("refuses more digits than are stored on either side of the point", () => {
    expect(isUnitPrice("0.00000000001")).toBe(false)
    expect(isUnitPrice("2.00000000000")).toBe(false)
    expect(isUnitPrice("1000000000000000000")).toBe(false)
    expect(isUnitPrice("9".repeat(900_000))).toBe(false)
  })
})

describe("isPercentage", () => {
  test.each(["0", "7.5", "9.975", "99.999999", "100", "100.000000"])("accepts %j", (value) => {
    expect(isPercentage(value)).toBe(true)
  })

  test.each(["", "-5", "100.000001", "7.", "9.1234567", "1000", "abc"])("refuses %j", (value) => {
    expect(isPercentage(value)).toBe(false)
  })
})

describe("isMarkup", () => {
  test.each(["0", "12.5", "250", "999.999999"])("accepts %j", (value) => {
    expect(isMarkup(value)).toBe(true)
  })

  test.each(["", "-5", "1000", "0.1234567", "7.", "abc"])("refuses %j", (value) => {
    expect(isMarkup(value)).toBe(false)
  })
})

describe("values read while they are typed", () => {
  test.each([
    { typed: "1", read: "1" },
    { typed: "1.", read: "1" },
    { typed: " 1.5 ", read: "1.5" },
    { typed: "0.29", read: "0.29" },
    { typed: undefined, read: "0" },
    { typed: "", read: "0" },
    { typed: ".", read: "0" },
    { typed: "-2", read: "0" },
    { typed: "1,5", read: "0" },
    { typed: "1e3", read: "0" },
    { typed: "1.2345678", read: "0" }
  ])("reads the quantity $typed as $read", ({ typed, read }) => {
    expect(readTypedQuantity(typed)).toBe(read)
  })

  test.each([
    { typed: "7.", read: "7" },
    { typed: "100", read: "100" },
    { typed: "100.01", read: "100" },
    { typed: undefined, read: "0" },
    { typed: "-5", read: "0" },
    { typed: "abc", read: "0" }
  ])("reads the percentage $typed as $read", ({ typed, read }) => {
    expect(readTypedPercentage(typed)).toBe(read)
  })

  test.each([
    { typed: " 12.3 ", read: "12.3" },
    { typed: "12.", read: "12" },
    { typed: "0.50", read: "0.50" },
    { typed: "0.0042", read: "0.0042" },
    { typed: "0.0000000001", read: "0.0000000001" },
    { typed: "0.00000000001", read: "0" },
    { typed: undefined, read: "0" },
    { typed: "", read: "0" },
    { typed: "-5", read: "0" }
  ])("reads the unit price $typed as $read", ({ typed, read }) => {
    expect(readTypedUnitPrice(typed)).toBe(read)
  })
})

describe("formatCentsForInput", () => {
  test("returns an empty string when there is no value", () => {
    expect(formatCentsForInput(null, "EUR")).toBe("")
  })

  test.each([
    { currency: "EUR", typed: "12.34" },
    { currency: "JPY", typed: "500" },
    { currency: "KWD", typed: "1.250" },
    { currency: "UGX", typed: "5" },
    { currency: "MGA", typed: "7.50" }
  ])("gives back the $typed typed in $currency", ({ currency, typed }) => {
    expect(formatCentsForInput(parseAmountToCents(typed, currency), currency)).toBe(typed)
  })
})

describe("formatCentsForFile", () => {
  test.each([
    { cents: 123_450, currency: "EUR", written: "1234.50" },
    { cents: -5, currency: "EUR", written: "-0.05" },
    { cents: 500, currency: "JPY", written: "500" },
    { cents: 1250, currency: "KWD", written: "1.250" }
  ])("writes $cents $currency as $written", ({ cents, currency, written }) => {
    expect(formatCentsForFile(cents, currency)).toBe(written)
  })

  test("writes a total beyond the safe integer range", () => {
    expect(formatCentsForFile(18_014_398_509_481_982, "EUR")).toBe("180143985094819.82")
  })
})

describe("formatUnitPriceForInput", () => {
  test.each([
    { stored: "95.0000000000", currency: "EUR", shown: "95.00" },
    { stored: "0.0042000000", currency: "EUR", shown: "0.0042" },
    { stored: "0.5000000000", currency: "EUR", shown: "0.50" },
    { stored: "500.0000000000", currency: "JPY", shown: "500" },
    { stored: "0.5000000000", currency: "JPY", shown: "0.5" },
    { stored: "1.2500000000", currency: "KWD", shown: "1.250" },
    { stored: "0.0000000000", currency: "EUR", shown: "0.00" },
    {
      stored: "999999999999999999.9999999999",
      currency: "EUR",
      shown: "999999999999999999.9999999999"
    }
  ])("shows $stored in $currency as $shown", ({ stored, currency, shown }) => {
    expect(formatUnitPriceForInput(stored, currency)).toBe(shown)
    expect(isUnitPrice(shown)).toBe(true)
  })

  test("throws for text that is not a price", () => {
    expect(() => formatUnitPriceForInput("1,50", "EUR")).toThrow("plain decimal")
  })
})

describe("toMajorUnits", () => {
  test("writes an amount as a decimal with the currency's digits", () => {
    expect(toMajorUnits(123456, "EUR")).toBe("1234.56")
    expect(toMajorUnits(5, "EUR")).toBe("0.05")
    expect(toMajorUnits(-5, "EUR")).toBe("-0.05")
    expect(toMajorUnits(0, "EUR")).toBe("0.00")
    expect(toMajorUnits(500, "JPY")).toBe("500")
    expect(toMajorUnits(1250, "KWD")).toBe("1.250")
  })

  test("keeps every digit of the largest amount", () => {
    expect(toMajorUnits(9007199254740991, "EUR")).toBe("90071992547409.91")
  })

  test("throws when the amount is not a safe integer", () => {
    expect(() => toMajorUnits(12.5, "EUR")).toThrow("not an integer")
    expect(() => toMajorUnits(2 ** 53, "EUR")).toThrow("safe integer")
  })
})

describe("rescaleAmount", () => {
  test("keeps the number that was typed", () => {
    expect(rescaleAmount(5000, { from: "EUR", to: "USD" })).toBe(5000)
    expect(rescaleAmount(5000, { from: "EUR", to: "JPY" })).toBe(50)
    expect(rescaleAmount(50, { from: "JPY", to: "KWD" })).toBe(50000)
  })

  test("gives null for a number that the other currency has too few decimals for", () => {
    expect(rescaleAmount(4950, { from: "EUR", to: "JPY" })).toBeNull()
    expect(rescaleAmount(1255, { from: "KWD", to: "EUR" })).toBeNull()
  })

  test("throws when the amount is not a safe integer or a currency has no minor unit", () => {
    expect(() => rescaleAmount(2 ** 53, { from: "EUR", to: "JPY" })).toThrow("safe integer")
    expect(() => rescaleAmount(5000, { from: "EUR", to: "XAU" })).toThrow(/no minor unit/i)
    expect(() => rescaleAmount(5000, { from: "ABC", to: "EUR" })).toThrow(/unknown currency/i)
  })
})

describe("rescaleStoredAmount", () => {
  test("keeps the number, and an amount that is not set", () => {
    expect(rescaleStoredAmount(5000, { from: "EUR", to: "KWD" })).toBe(50000)
    expect(rescaleStoredAmount(0, { from: "EUR", to: "JPY" })).toBe(0)
    expect(rescaleStoredAmount(null, { from: "EUR", to: "JPY" })).toBeNull()
  })

  test("gives undefined for a number that the other currency cannot hold", () => {
    expect(rescaleStoredAmount(4950, { from: "EUR", to: "JPY" })).toBeUndefined()
    expect(rescaleStoredAmount(9007199254740991, { from: "EUR", to: "KWD" })).toBeUndefined()
  })

  test("throws when a currency has no minor unit", () => {
    expect(() => rescaleStoredAmount(5000, { from: "EUR", to: "XAU" })).toThrow(/no minor unit/i)
  })
})

describe("compareAmounts", () => {
  test("orders amounts of different currencies by their major units", () => {
    const fiveEuros = { amount: 500, currency: "EUR" }
    const fiveHundredEuros = { amount: 50000, currency: "EUR" }
    const fiveHundredYen = { amount: 500, currency: "JPY" }

    expect(compareAmounts(fiveHundredYen, fiveEuros)).toBeGreaterThan(0)
    expect(compareAmounts(fiveEuros, fiveHundredYen)).toBeLessThan(0)
    expect(compareAmounts(fiveHundredYen, fiveHundredEuros)).toBe(0)
  })

  // Not any two large amounts: floats lose this pair whether the amounts are scaled up or divided
  // into major units, and tell most others apart one way or the other.
  test("tells apart two amounts one thousandth apart near the end of the safe range", () => {
    const larger = { amount: 900719925474094, currency: "EUR" }
    const smaller = { amount: 9007199254740939, currency: "KWD" }

    expect(compareAmounts(larger, smaller)).toBeGreaterThan(0)
  })

  test("compares totals beyond the safe integer range", () => {
    const larger = { amount: 18_014_398_509_481_984, currency: "JPY" }
    const smaller = { amount: 36_028_797_018_963_968, currency: "EUR" }

    expect(compareAmounts(larger, smaller)).toBeGreaterThan(0)
    expect(compareAmounts(smaller, larger)).toBeLessThan(0)
  })

  test("throws when an amount is not an integer", () => {
    const euros = { amount: 500, currency: "EUR" }

    expect(() => compareAmounts(euros, { amount: 0.5, currency: "EUR" })).toThrow("not an integer")
  })
})

describe("rankCurrencyTotals", () => {
  test("lists the total of each currency, the largest first", () => {
    const totals = new Map([
      ["EUR", requireAmount("5.00", "EUR")],
      ["KWD", requireAmount("1.250", "KWD")],
      ["JPY", requireAmount("500", "JPY")]
    ])

    expect(rankCurrencyTotals(totals)).toEqual([
      { currency: "JPY", totalCents: requireAmount("500", "JPY") },
      { currency: "EUR", totalCents: requireAmount("5.00", "EUR") },
      { currency: "KWD", totalCents: requireAmount("1.250", "KWD") }
    ])
    expect(rankCurrencyTotals(new Map())).toEqual([])
  })
})

describe("approximateMajorUnits", () => {
  test("gives the major units of an amount, and of a total beyond the safe integer range", () => {
    expect(approximateMajorUnits(1234, "EUR")).toBe(12.34)
    expect(approximateMajorUnits(18_014_398_509_481_984, "EUR")).toBe(180_143_985_094_819.84)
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

  // Past about 1.8e308 a `number` is Infinity, which is what `parseAmountToCents` gives for such a
  // text when it is given no currency.
  test.each<{ value: bigint | number | string }>([
    { value: 2 ** 53 },
    { value: 9007199254740992n },
    { value: "-9007199254740992" },
    { value: "9".repeat(400) },
    { value: Number.POSITIVE_INFINITY },
    { value: Number.NEGATIVE_INFINITY }
  ])("throws an error a caller can tell from the others when $value is too large", ({ value }) => {
    expect(() => toSafeAmount(value)).toThrow(UnsafeAmountError)
  })

  test("throws that error for a line whose amount is too large", () => {
    expect(() => priceLine({ quantity: "2", unitPrice: "90071992547409.91" }, 2)).toThrow(
      UnsafeAmountError
    )
    expect(() => priceLine({ quantity: "two", unitPrice: "1" }, 2)).not.toThrow(UnsafeAmountError)
  })

  test.each([{ value: "" }, { value: "12.50" }, { value: 12.5 }, { value: Number.NaN }])(
    'throws an ordinary error when "$value" is not an integer',
    ({ value }) => {
      expect(() => toSafeAmount(value)).toThrow("not an integer")
      expect(() => toSafeAmount(value)).not.toThrow(UnsafeAmountError)
    }
  )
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

  // The exact shares are 1/3, 1/3 and 7/3, a three-way tie. As floats the last one drops the
  // largest fraction, so a comparison of floats gives the unit to the last line.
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

  test("throws when the amount or a weight is not an integer", () => {
    expect(() => allocateAmount(1.5, [1])).toThrow("not an integer")
    expect(() => allocateAmount(1, [0.5])).toThrow("not an integer")
  })
})
