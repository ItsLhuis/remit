import { describe, expect, test } from "vitest"

import {
  addDecimals,
  multiplyDecimals,
  normalizeDecimal,
  parseDecimal,
  rescaleDecimal,
  roundQuotient,
  toPlainDecimal
} from "../decimal"

describe("parseDecimal", () => {
  test("keeps every decimal the text states when no scale is given", () => {
    expect(parseDecimal("12.34")).toEqual({ units: 1234n, scale: 2 })
    expect(parseDecimal("-0.05")).toEqual({ units: -5n, scale: 2 })
    expect(parseDecimal("007.10")).toEqual({ units: 710n, scale: 2 })
    expect(parseDecimal("0")).toEqual({ units: 0n, scale: 0 })
  })

  test("keeps digits a float cannot hold", () => {
    expect(parseDecimal("12345678901234567890.0123456789")).toEqual({
      units: 123456789012345678900123456789n,
      scale: 10
    })
  })

  test("returns the value at the given scale", () => {
    expect(parseDecimal("1.5", { scale: 2 })).toEqual({ units: 150n, scale: 2 })
    expect(parseDecimal("500", { scale: 0 })).toEqual({ units: 500n, scale: 0 })
    expect(parseDecimal("2.000000", { scale: 6 })).toEqual({ units: 2000000n, scale: 6 })
  })

  test("refuses more decimals than the scale, trailing zeros included", () => {
    expect(parseDecimal("1.234", { scale: 2 })).toBeNull()
    expect(parseDecimal("1.500", { scale: 2 })).toBeNull()
    expect(parseDecimal("1.0", { scale: 0 })).toBeNull()
  })

  test("refuses more digits before the point than it is told to take, leading zeros aside", () => {
    expect(parseDecimal("-99.5", { scale: 1, wholeDigits: 2 })).toEqual({ units: -995n, scale: 1 })
    expect(parseDecimal("0099", { scale: 0, wholeDigits: 2 })).toEqual({ units: 99n, scale: 0 })
    expect(parseDecimal("100", { scale: 1, wholeDigits: 2 })).toBeNull()
    expect(parseDecimal("-100", { scale: 1, wholeDigits: 2 })).toBeNull()
  })

  test.each([
    "",
    " ",
    "-",
    ".",
    ".5",
    "5.",
    "+1",
    "--1",
    "1e3",
    "0x10",
    "1.2.3",
    "1,5",
    "1,500.00",
    "1 000",
    " 1",
    "1 ",
    "1\n",
    "1 EUR",
    "10%",
    "NaN",
    "Infinity"
  ])("refuses %j because it is not a plain decimal", (value) => {
    expect(parseDecimal(value)).toBeNull()
  })
})

describe("addDecimals", () => {
  test("adds at the larger of the two scales without losing a decimal", () => {
    expect(addDecimals({ units: 2675n, scale: 3 }, { units: 1n, scale: 2 })).toEqual({
      units: 2685n,
      scale: 3
    })
    expect(addDecimals({ units: 5n, scale: 0 }, { units: -25n, scale: 2 })).toEqual({
      units: 475n,
      scale: 2
    })
  })
})

describe("multiplyDecimals", () => {
  test("multiplies without losing a decimal", () => {
    expect(multiplyDecimals({ units: 29n, scale: 2 }, { units: 50n, scale: 2 })).toEqual({
      units: 1450n,
      scale: 4
    })
    expect(multiplyDecimals({ units: -15n, scale: 1 }, { units: 3n, scale: 0 })).toEqual({
      units: -45n,
      scale: 1
    })
  })
})

describe("rescaleDecimal", () => {
  test("writes the same value at a larger or an equal scale", () => {
    expect(rescaleDecimal({ units: 5n, scale: 0 }, 2)).toEqual({ units: 500n, scale: 2 })
    expect(rescaleDecimal({ units: -125n, scale: 2 }, 3)).toEqual({ units: -1250n, scale: 3 })
    expect(rescaleDecimal({ units: 125n, scale: 2 }, 2)).toEqual({ units: 125n, scale: 2 })
  })

  test("writes the same value at a smaller scale when only zeros are dropped", () => {
    expect(rescaleDecimal({ units: 1250n, scale: 3 }, 2)).toEqual({ units: 125n, scale: 2 })
    expect(rescaleDecimal({ units: -500n, scale: 2 }, 0)).toEqual({ units: -5n, scale: 0 })
  })

  test("returns null when the smaller scale cannot hold the value", () => {
    expect(rescaleDecimal({ units: 1255n, scale: 3 }, 2)).toBeNull()
    expect(rescaleDecimal({ units: -4950n, scale: 2 }, 0)).toBeNull()
  })
})

describe("roundQuotient", () => {
  test.each([
    { numerator: 5n, denominator: 2n, expected: 3n },
    { numerator: -5n, denominator: 2n, expected: -3n },
    { numerator: 5n, denominator: -2n, expected: -3n },
    { numerator: -5n, denominator: -2n, expected: 3n },
    { numerator: 7n, denominator: 2n, expected: 4n },
    { numerator: 1n, denominator: 2n, expected: 1n },
    { numerator: -1n, denominator: 2n, expected: -1n }
  ])("rounds $numerator / $denominator away from zero by default", (row) => {
    expect(roundQuotient(row.numerator, row.denominator)).toBe(row.expected)
    expect(roundQuotient(row.numerator, row.denominator, "halfAwayFromZero")).toBe(row.expected)
  })

  test.each([
    { numerator: 1n, denominator: 2n, expected: 0n },
    { numerator: 3n, denominator: 2n, expected: 2n },
    { numerator: 5n, denominator: 2n, expected: 2n },
    { numerator: 7n, denominator: 2n, expected: 4n },
    { numerator: -5n, denominator: 2n, expected: -2n },
    { numerator: -7n, denominator: 2n, expected: -4n },
    { numerator: 7n, denominator: -2n, expected: -4n }
  ])("rounds $numerator / $denominator to the even neighbour in halfEven", (row) => {
    expect(roundQuotient(row.numerator, row.denominator, "halfEven")).toBe(row.expected)
  })

  test.each([
    { numerator: 0n, denominator: 3n, expected: 0n },
    { numerator: 6n, denominator: 3n, expected: 2n },
    { numerator: 7n, denominator: 3n, expected: 2n },
    { numerator: 8n, denominator: 3n, expected: 3n },
    { numerator: -7n, denominator: 3n, expected: -2n },
    { numerator: -8n, denominator: 3n, expected: -3n },
    { numerator: 7n, denominator: -3n, expected: -2n },
    { numerator: 1n, denominator: -3n, expected: 0n }
  ])("rounds $numerator / $denominator to the nearest integer in both modes", (row) => {
    expect(roundQuotient(row.numerator, row.denominator)).toBe(row.expected)
    expect(roundQuotient(row.numerator, row.denominator, "halfEven")).toBe(row.expected)
  })

  test("throws when the denominator is zero", () => {
    expect(() => roundQuotient(1n, 0n)).toThrow(RangeError)
  })
})

describe("normalizeDecimal", () => {
  test.each([
    { value: "2.000000", expected: "2" },
    { value: "23.500000", expected: "23.5" },
    { value: "0.0042000000", expected: "0.0042" },
    { value: "-1.50", expected: "-1.5" },
    { value: "-0.05", expected: "-0.05" },
    { value: "007.5", expected: "7.5" },
    { value: "100", expected: "100" },
    { value: "0.000000", expected: "0" },
    { value: "-0.00", expected: "0" }
  ])("writes $value as $expected", ({ value, expected }) => {
    expect(normalizeDecimal(value)).toBe(expected)
  })

  test("returns null when the value is not a plain decimal", () => {
    expect(normalizeDecimal("")).toBeNull()
    expect(normalizeDecimal("1e3")).toBeNull()
  })

  test("returns null for a column that holds none", () => {
    expect(normalizeDecimal(null)).toBeNull()
  })
})

describe("toPlainDecimal", () => {
  test("drops the zeros a column pads a value with", () => {
    expect(toPlainDecimal("1.50")).toBe("1.5")
    expect(toPlainDecimal("2.00")).toBe("2")
  })

  test("returns text that is not a plain decimal as it is", () => {
    expect(toPlainDecimal("1e3")).toBe("1e3")
  })
})
