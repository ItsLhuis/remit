import { describe, expect, test } from "vitest"

import { CURRENCIES, formatCentsForInput } from "@remit/core"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { fromStripeAmount, hasStripeAmountRule, toStripeAmount } from "../stripeAmount"

// Every list below is a literal copied from Stripe's Supported currencies page or from the ISO
// list. Deriving one from the currency table would let a wrong rule agree with itself.
const MAJOR_UNIT_CODES = [
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF"
]

const TWO_DECIMAL_WHOLE_CODES = ["ISK", "UGX"]

const MINOR_UNIT_CODES = `
  AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF
  CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL
  HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MKD MMK MNT MOP
  MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR
  SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD
  UYU UZS VED VES WST XCD XCG YER ZAR ZMW ZWG
`
  .trim()
  .split(/\s+/)

function chargeTyped(typed: string, currency: string): number | null {
  return toStripeAmount(toStoredAmount(typed, currency), currency)
}

function readCharged(stripeAmount: number, currency: string): string {
  return formatCentsForInput(fromStripeAmount(stripeAmount, currency), currency)
}

describe("hasStripeAmountRule", () => {
  test("offers card payment in exactly the currencies Stripe's page gives a rule for", () => {
    const offered = CURRENCIES.map(({ code }) => code).filter(hasStripeAmountRule)

    expect(offered).toEqual(
      [...MAJOR_UNIT_CODES, ...TWO_DECIMAL_WHOLE_CODES, ...MINOR_UNIT_CODES].toSorted()
    )
    expect(offered).toHaveLength(148)
  })

  test.each([
    ["with three decimals", ["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]],
    ["that is a fund", ["CLF", "UYI", "USN", "CHE"]],
    ["that is a metal", ["XAU", "XAG"]],
    ["that is withdrawn", ["BGN", "HRK", "DEM"]],
    ["that is unknown", ["ABC", "eur", ""]]
  ])("has no rule for a currency %s", (_, codes) => {
    expect(codes.filter(hasStripeAmountRule)).toEqual([])
  })
})

describe("toStripeAmount", () => {
  test.each([
    ["12.34", "EUR", 1234],
    ["1234.50", "HUF", 123450],
    ["500", "JPY", 500],
    ["7.00", "MGA", 7],
    ["5", "UGX", 500],
    ["5", "ISK", 500]
  ])("charges %s %s as %i", (typed, currency, stripeAmount) => {
    expect(chargeTyped(typed, currency)).toBe(stripeAmount)
  })

  test("sends each currency at the scale Stripe's page gives it", () => {
    const codesCharging = (stripeAmount: number) =>
      CURRENCIES.map(({ code }) => code)
        .filter(hasStripeAmountRule)
        .filter((code) => chargeTyped("7", code) === stripeAmount)

    expect(codesCharging(7)).toEqual(MAJOR_UNIT_CODES)
    expect(codesCharging(700)).toEqual([...TWO_DECIMAL_WHOLE_CODES, ...MINOR_UNIT_CODES].toSorted())
  })

  test("refuses a fraction of an ariary, which Stripe cannot charge", () => {
    expect(chargeTyped("7.50", "MGA")).toBeNull()
  })

  test.each(["KWD", "IQD", "BGN"])("refuses an amount in %s, which has no rule", (currency) => {
    expect(chargeTyped("7", currency)).toBeNull()
  })

  test("refuses an amount in a code with no minor unit instead of throwing", () => {
    expect(toStripeAmount(700, "XAU")).toBeNull()
    expect(toStripeAmount(700, "ABC")).toBeNull()
  })
})

describe("fromStripeAmount", () => {
  test.each([
    [1234, "EUR", "12.34"],
    [123450, "HUF", "1234.50"],
    [500, "JPY", "500"],
    [7, "MGA", "7.00"],
    [500, "UGX", "5"],
    [500, "ISK", "5"]
  ])("reads %i %s back as %s", (stripeAmount, currency, typed) => {
    expect(readCharged(stripeAmount, currency)).toBe(typed)
  })

  test.each([
    [550, "UGX"],
    [501, "ISK"]
  ])("refuses %i %s, which does not end in 00", (stripeAmount, currency) => {
    expect(fromStripeAmount(stripeAmount, currency)).toBeNull()
  })

  test.each(["KWD", "IQD", "BGN", "XAU", "ABC"])("refuses an amount in %s", (currency) => {
    expect(fromStripeAmount(1250, currency)).toBeNull()
  })

  test("refuses an amount beyond the safe integer range instead of losing digits", () => {
    expect(readCharged(9_007_199_254_740_991, "EUR")).toBe("90071992547409.91")
    expect(fromStripeAmount(9_007_199_254_740_991, "MGA")).toBeNull()
  })
})
