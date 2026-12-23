import { describe, expect, test } from "vitest"

import {
  formatCompactCurrency,
  formatCompactNumber,
  formatCurrency,
  formatDay,
  formatHundredthHours,
  formatMonthShort,
  formatPercentage,
  formatQuantity,
  formatUnitPrice
} from "../format"

// Load-bearing, not leftover configuration: `formatDay` and `formatMonthShort` pass no `timeZone`,
// so they render a UTC instant in whatever zone the process runs in. Without this pin the
// `Date.UTC(2026, 0, 15)` assertions below pass in Europe and fail west of Greenwich.
process.env.TZ = "UTC"

describe("formatCompactNumber", () => {
  test("returns the plain value when below one thousand", () => {
    expect(formatCompactNumber(100, "en-US")).toBe("100")
  })

  test("abbreviates thousands with a single fraction digit", () => {
    expect(formatCompactNumber(1500, "en-US")).toBe("1.5K")
  })

  test("abbreviates millions", () => {
    expect(formatCompactNumber(1_000_000, "en-US")).toBe("1M")
  })

  test("returns zero unchanged", () => {
    expect(formatCompactNumber(0, "en-US")).toBe("0")
  })
})

describe("formatCurrency", () => {
  test("shows a two-decimal currency in the reader's locale", () => {
    expect(formatCurrency(123450, "EUR", "en-US")).toBe("€1,234.50")
    expect(formatCurrency(123450, "EUR", "de-DE")).toBe("1.234,50\u00a0€")
    expect(formatCurrency(-5, "USD", "en-US")).toBe("-$0.05")
  })

  // `Intl` shows none for these currencies, whatever ISO 4217 says.
  test.each(["HUF", "IDR", "COP"])("shows the two decimals ISO gives %s", (currency) => {
    expect(formatCurrency(123450, currency, "en-US")).toBe(`${currency}\u00a01,234.50`)
  })

  test("shows three decimals in KWD and IQD and none in JPY", () => {
    expect(formatCurrency(125, "KWD", "en-US")).toBe("KWD\u00a01.250")
    expect(formatCurrency(125, "IQD", "en-US")).toBe("IQD\u00a01.250")
    expect(formatCurrency(50000, "JPY", "en-US")).toBe("¥500")
  })

  test("shows an amount in a withdrawn currency", () => {
    expect(formatCurrency(123450, "BGN", "en-US")).toBe("BGN\u00a01,234.50")
  })

  test("rounds for display an amount with more decimals than its currency", () => {
    expect(formatCurrency(50050, "JPY", "en-US")).toBe("¥501")
  })

  test("keeps every digit of the largest amount", () => {
    expect(formatCurrency(9007199254740991, "EUR", "en-US")).toBe("€90,071,992,547,409.91")
  })

  // A form's live preview multiplies what is being typed, so it can go beyond the safe range.
  test("shows a number beyond the safe range instead of throwing", () => {
    expect(formatCurrency(1e21, "EUR", "en-US")).toBe("€10,000,000,000,000,000,000.00")
  })

  test("keeps the sign of a negated zero", () => {
    expect(formatCurrency(-0, "EUR", "en-US")).toBe("-€0.00")
    expect(formatCurrency(0, "EUR", "en-US")).toBe("€0.00")
  })

  test("throws when the currency is unknown or has no minor unit", () => {
    expect(() => formatCurrency(100, "ABC", "en-US")).toThrow(/unknown currency/i)
    expect(() => formatCurrency(100, "XAU", "en-US")).toThrow(/no minor unit/i)
  })
})

describe("formatUnitPrice", () => {
  test("shows at least the currency's digits", () => {
    expect(formatUnitPrice("95", "EUR", "en-US")).toBe("€95.00")
    expect(formatUnitPrice("95.5000000000", "EUR", "en-US")).toBe("€95.50")
    expect(formatUnitPrice("500.0000000000", "JPY", "en-US")).toBe("¥500")
    expect(formatUnitPrice("1.25", "KWD", "en-US")).toBe("KWD\u00a01.250")
  })

  test("shows a price below one minor unit, up to ten decimals", () => {
    expect(formatUnitPrice("0.0042", "EUR", "en-US")).toBe("€0.0042")
    expect(formatUnitPrice("0.5", "JPY", "en-US")).toBe("¥0.5")
    expect(formatUnitPrice("0.0000000001", "EUR", "de-DE")).toBe("0,0000000001\u00a0€")
  })

  test("keeps digits a float cannot hold", () => {
    expect(formatUnitPrice("123456789012345678.0123456789", "EUR", "en-US")).toBe(
      "€123,456,789,012,345,678.0123456789"
    )
  })

  test("throws when the price is not a plain decimal", () => {
    expect(() => formatUnitPrice("1,50", "EUR", "en-US")).toThrow("decimal")
    expect(() => formatUnitPrice("", "EUR", "en-US")).toThrow("decimal")
  })
})

describe("formatQuantity", () => {
  test("drops trailing zeros and keeps up to six decimals", () => {
    expect(formatQuantity("2.000000", "en-US")).toBe("2")
    expect(formatQuantity("1.500000", "de-DE")).toBe("1,5")
    expect(formatQuantity("12345.234567", "en-US")).toBe("12,345.234567")
  })

  test("throws when the quantity is not a plain decimal", () => {
    expect(() => formatQuantity("1e3", "en-US")).toThrow("decimal")
  })
})

describe("formatHundredthHours", () => {
  test("writes two decimals with a point and no grouping", () => {
    expect(formatHundredthHours(150)).toBe("1.50")
    expect(formatHundredthHours(5)).toBe("0.05")
    expect(formatHundredthHours(0)).toBe("0.00")
    expect(formatHundredthHours(123456)).toBe("1234.56")
  })
})

describe("formatCompactCurrency", () => {
  test("keeps exact cents when the value is below the compact threshold", () => {
    expect(formatCompactCurrency(123450, "USD", "en-US")).toBe("$1,234.50")
  })

  test("abbreviates at the compact threshold", () => {
    expect(formatCompactCurrency(1000000, "USD", "en-US")).toBe("$10K")
  })

  test("abbreviates hundreds of thousands", () => {
    expect(formatCompactCurrency(10000000, "USD", "en-US")).toBe("$100K")
  })

  test("abbreviates millions with a single fraction digit", () => {
    expect(formatCompactCurrency(123456789, "USD", "en-US")).toBe("$1.2M")
  })

  test("shows the currency's own digits below the threshold", () => {
    expect(formatCompactCurrency(999999, "HUF", "en-US")).toBe("HUF\u00a09,999.99")
    expect(formatCompactCurrency(125, "KWD", "en-US")).toBe("KWD\u00a01.250")
    expect(formatCompactCurrency(50000, "JPY", "en-US")).toBe("¥500")
  })

  test("abbreviates at the same major-unit threshold in every currency", () => {
    expect(formatCompactCurrency(1000000, "JPY", "en-US")).toBe("¥10K")
    expect(formatCompactCurrency(-1250000, "KWD", "en-US")).toBe("-KWD\u00a012.5K")
  })

  // A chart places its axis ticks between two minor units when the values are small.
  test("rounds a tick between two minor units instead of throwing", () => {
    expect(formatCompactCurrency(12.5, "EUR", "en-US")).toBe("€0.13")
    expect(formatCompactCurrency(0.25, "EUR", "en-US")).toBe("€0.00")
  })
})

describe("formatDay", () => {
  test("formats a date as a medium-style day", () => {
    expect(formatDay(new Date(Date.UTC(2026, 0, 15)), "en-US")).toBe("Jan 15, 2026")
  })

  test("respects the requested locale", () => {
    expect(formatDay(new Date(Date.UTC(2026, 0, 15)), "en-GB")).toBe("15 Jan 2026")
  })
})

describe("formatMonthShort", () => {
  test("formats a year-month key as a short month name", () => {
    expect(formatMonthShort("2026-03", "en-US")).toBe("Mar")
  })

  test("formats the first month of the year", () => {
    expect(formatMonthShort("2026-01", "en-US")).toBe("Jan")
  })

  test("respects the requested locale", () => {
    expect(formatMonthShort("2026-05", "es-ES")).toBe("may")
  })
})

describe("formatPercentage", () => {
  test("drops trailing zeros", () => {
    expect(formatPercentage("20", "en-US")).toBe("20")
    expect(formatPercentage("23.000000", "en-US")).toBe("23")
    expect(formatPercentage("7.500000", "de-DE")).toBe("7,5")
  })

  test("keeps up to six decimals", () => {
    expect(formatPercentage("9.975", "en-US")).toBe("9.975")
    expect(formatPercentage("0.000001", "en-US")).toBe("0.000001")
    expect(formatPercentage("1.23456789", "en-US")).toBe("1.234568")
  })

  test("throws when the percentage is not a plain decimal", () => {
    expect(() => formatPercentage("23%", "en-US")).toThrow("decimal")
  })
})
