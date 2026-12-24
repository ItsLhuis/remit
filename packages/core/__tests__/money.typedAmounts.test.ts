import { describe, expect, test } from "vitest"

import {
  getAmountRefusal,
  getTypedAmountDigits,
  isAmountText,
  readTypedAmount,
  requireAmount
} from "../money"

describe("getAmountRefusal", () => {
  test.each([
    { value: " 12.34 ", currency: "EUR", refusal: null },
    { value: "500", currency: "JPY", refusal: null },
    { value: "1.250", currency: "KWD", refusal: null },
    { value: "90071992547409.91", currency: "EUR", refusal: null },
    { value: "12.345", currency: "EUR", refusal: "tooManyDecimals" },
    { value: "500.00", currency: "JPY", refusal: "tooManyDecimals" },
    { value: "1.255", currency: "KWD", refusal: "tooManyDecimals" },
    { value: "90071992547409.92", currency: "EUR", refusal: "tooLarge" },
    { value: "", currency: "EUR", refusal: "malformed" },
    { value: "-5", currency: "EUR", refusal: "malformed" },
    { value: "1,5", currency: "EUR", refusal: "malformed" }
  ])("gives $refusal for $value in $currency", ({ value, currency, refusal }) => {
    expect(getAmountRefusal(value, currency)).toBe(refusal)
  })

  test("asks for fewer decimals before it asks for a smaller amount", () => {
    expect(getAmountRefusal("99999999999999999999.999", "EUR")).toBe("tooManyDecimals")
  })

  test("throws when the currency has no minor unit", () => {
    expect(() => getAmountRefusal("abc", "XAU")).toThrow(/no minor unit/i)
  })
})

// Written without the number itself, which follows the scale amounts are stored at.
describe("getTypedAmountDigits", () => {
  test.each(["EUR", "JPY", "KWD", "MGA", "UGX", "CLF"])("is the most that %s takes", (currency) => {
    const digits = getTypedAmountDigits(currency)
    const longest = digits === 0 ? "1" : `1.${"1".repeat(digits)}`
    const tooLong = `1.${"1".repeat(digits + 1)}`

    expect(getAmountRefusal(longest, currency)).toBeNull()
    expect(getAmountRefusal(tooLong, currency)).toBe("tooManyDecimals")
  })
})

describe("isAmountText", () => {
  test.each(["0", "500", "12.345", "0.00001"])("accepts %j", (value) => {
    expect(isAmountText(value)).toBe(true)
  })

  test.each(["", "-5", "-0", "12.", ".5", "1,5", "1e3", " 1"])("refuses %j", (value) => {
    expect(isAmountText(value)).toBe(false)
  })
})

describe("requireAmount", () => {
  test("gives the amount that is stored", () => {
    expect(requireAmount(" 12.30 ", "EUR")).toBe(1230)
    expect(requireAmount("0", "EUR")).toBe(0)
  })

  test.each([
    { value: "", currency: "EUR" },
    { value: "500.5", currency: "JPY" },
    { value: "90071992547409.92", currency: "EUR" }
  ])("throws for $value in $currency instead of giving none", ({ value, currency }) => {
    expect(() => requireAmount(value, currency)).toThrow(/not an amount/i)
  })
})

describe("readTypedAmount", () => {
  test.each([
    { typed: " 12.30 ", currency: "EUR", amount: 1230 },
    { typed: undefined, currency: "EUR", amount: 0 },
    { typed: "", currency: "EUR", amount: 0 },
    { typed: "-5", currency: "EUR", amount: 0 },
    { typed: "12.345", currency: "EUR", amount: 0 },
    { typed: "500.5", currency: "JPY", amount: 0 },
    { typed: "99999999999999999999", currency: "EUR", amount: 9007199254740991 }
  ])("reads $typed in $currency as $amount", ({ typed, currency, amount }) => {
    expect(readTypedAmount(typed, currency)).toBe(amount)
  })
})
