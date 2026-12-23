import { describe, expect, test } from "vitest"

import {
  CURRENCIES,
  getCurrency,
  getCurrencyDigits,
  isSelectableCurrency,
  listSelectableCurrencies
} from "../currencies"

// Every list below is a literal copied from the SIX lists. Deriving one from `CURRENCIES` would let
// a wrong row agree with itself.
const EXPONENTS_OTHER_THAN_TWO = {
  BHD: 3,
  BIF: 0,
  CLF: 4,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  IQD: 3,
  ISK: 0,
  JOD: 3,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  PYG: 0,
  RWF: 0,
  TND: 3,
  UGX: 0,
  UYI: 0,
  UYW: 4,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0
}

const CURRENT_CODES_WITHOUT_EXPONENT = [
  "XAG",
  "XAU",
  "XBA",
  "XBB",
  "XBC",
  "XBD",
  "XDR",
  "XPD",
  "XPT",
  "XSU",
  "XTS",
  "XUA",
  "XXX"
]

const FUND_CODES = ["BOV", "CHE", "CHW", "CLF", "COU", "MXV", "USN", "UYI", "UYW", "XAD"]

const WITHDRAWN_CODES_WITH_EXPONENT = {
  ANG: "2025-03",
  BGN: "2026-01",
  EEK: "2011-01",
  HRK: "2023-01",
  LTL: "2014-12",
  LVL: "2014-01",
  SLL: "2023-12",
  VEF: "2018-08"
}

describe("the ISO 4217 table", () => {
  test("gives the listed exponent to every currency whose exponent is not 2", () => {
    const exponents = CURRENCIES.filter(({ exponent }) => exponent !== null && exponent !== 2).map(
      ({ code, exponent }) => [code, exponent]
    )

    expect(Object.fromEntries(exponents)).toEqual(EXPONENTS_OTHER_THAN_TWO)
  })

  test("gives no exponent to the current codes ISO lists without minor units", () => {
    const codes = CURRENCIES.filter(
      ({ exponent, withdrawnIn }) => exponent === null && withdrawnIn === null
    ).map(({ code }) => code)

    expect(codes.toSorted()).toEqual(CURRENT_CODES_WITHOUT_EXPONENT)
  })

  test("gives an exponent to eight withdrawn codes only, each with its last withdrawal month", () => {
    const withdrawn = CURRENCIES.filter(
      ({ exponent, withdrawnIn }) => exponent !== null && withdrawnIn !== null
    )

    expect(
      Object.fromEntries(withdrawn.map(({ code, withdrawnIn }) => [code, withdrawnIn]))
    ).toEqual(WITHDRAWN_CODES_WITH_EXPONENT)
    expect(withdrawn.map(({ exponent }) => exponent)).toEqual([2, 2, 2, 2, 2, 2, 2, 2])
  })

  test("repeats no code, and no numeric code among current entries", () => {
    const codes = CURRENCIES.map(({ code }) => code)
    const currentNumericCodes = CURRENCIES.filter(({ withdrawnIn }) => withdrawnIn === null).map(
      ({ numericCode }) => numericCode
    )

    expect(findRepeated(codes)).toEqual([])
    expect(findRepeated(currentNumericCodes)).toEqual([])
  })
})

describe("looking up a currency", () => {
  test("returns the whole entry for a known code and null for an unknown one", () => {
    expect(getCurrency("ALL")).toEqual({
      code: "ALL",
      numericCode: "008",
      name: "Lek",
      exponent: 2,
      isFund: false,
      withdrawnIn: null
    })
    expect(getCurrency("ABC")).toBeNull()
  })

  test("returns the digits of a current and of a withdrawn currency", () => {
    expect(getCurrencyDigits("EUR")).toBe(2)
    expect(getCurrencyDigits("JPY")).toBe(0)
    expect(getCurrencyDigits("KWD")).toBe(3)
    expect(getCurrencyDigits("BGN")).toBe(2)
  })

  test.each(["ABC", "eur", ""])("throws for the unknown code %j", (code) => {
    expect(() => getCurrencyDigits(code)).toThrow(/unknown currency/i)
  })

  test.each(["XAU", "XXX", "DEM"])("throws for %s, which has no exponent", (code) => {
    expect(() => getCurrencyDigits(code)).toThrow(/no minor unit/i)
  })
})

describe("choosing a currency", () => {
  test("accepts current currencies whatever their exponent", () => {
    expect(["EUR", "JPY", "KWD", "VND", "XAF", "VES"].every(isSelectableCurrency)).toBe(true)
  })

  test.each([
    ["fund codes", FUND_CODES],
    ["withdrawn codes", Object.keys(WITHDRAWN_CODES_WITH_EXPONENT)],
    ["codes without an exponent", CURRENT_CODES_WITHOUT_EXPONENT],
    ["unknown codes", ["ABC", "eur", ""]]
  ])("refuses %s", (_kind, codes) => {
    expect(codes.filter(isSelectableCurrency)).toEqual([])
  })

  test("lists exactly the selectable currencies when there is no current code", () => {
    const codes = listSelectableCurrencies().map(({ code }) => code)

    expect(codes).toContain("EUR")
    expect(codes).toEqual(CURRENCIES.map(({ code }) => code).filter(isSelectableCurrency))
  })

  test("adds the current code to the list when it is withdrawn", () => {
    const codes = listSelectableCurrencies("BGN").map(({ code }) => code)

    expect(codes.filter((code) => !isSelectableCurrency(code))).toEqual(["BGN"])
    expect(codes).toHaveLength(listSelectableCurrencies().length + 1)
  })

  test.each(["EUR", "CLF", "XAU", "DEM", "ABC", ""])(
    "leaves the list unchanged when the current code is %j",
    (currentCode) => {
      expect(listSelectableCurrencies(currentCode)).toEqual(listSelectableCurrencies())
    }
  )
})

function findRepeated(values: (string | null)[]): (string | null)[] {
  return values.filter((value, index) => values.indexOf(value) !== index)
}
