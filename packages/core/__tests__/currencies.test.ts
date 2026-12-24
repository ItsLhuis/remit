import { describe, expect, test } from "vitest"

import {
  CURRENCIES,
  getCurrency,
  getCurrencyDigits,
  hasCurrencyDigits,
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

const SELECTABLE_CURRENCIES = `
  AED 784, AFN 971, ALL 008, AMD 051, AOA 973, ARS 032, AUD 036, AWG 533,
  AZN 944, BAM 977, BBD 052, BDT 050, BHD 048, BIF 108, BMD 060, BND 096,
  BOB 068, BRL 986, BSD 044, BTN 064, BWP 072, BYN 933, BZD 084, CAD 124,
  CDF 976, CHF 756, CLP 152, CNY 156, COP 170, CRC 188, CUP 192, CVE 132,
  CZK 203, DJF 262, DKK 208, DOP 214, DZD 012, EGP 818, ERN 232, ETB 230,
  EUR 978, FJD 242, FKP 238, GBP 826, GEL 981, GHS 936, GIP 292, GMD 270,
  GNF 324, GTQ 320, GYD 328, HKD 344, HNL 340, HTG 332, HUF 348, IDR 360,
  ILS 376, INR 356, IQD 368, IRR 364, ISK 352, JMD 388, JOD 400, JPY 392,
  KES 404, KGS 417, KHR 116, KMF 174, KPW 408, KRW 410, KWD 414, KYD 136,
  KZT 398, LAK 418, LBP 422, LKR 144, LRD 430, LSL 426, LYD 434, MAD 504,
  MDL 498, MGA 969, MKD 807, MMK 104, MNT 496, MOP 446, MRU 929, MUR 480,
  MVR 462, MWK 454, MXN 484, MYR 458, MZN 943, NAD 516, NGN 566, NIO 558,
  NOK 578, NPR 524, NZD 554, OMR 512, PAB 590, PEN 604, PGK 598, PHP 608,
  PKR 586, PLN 985, PYG 600, QAR 634, RON 946, RSD 941, RUB 643, RWF 646,
  SAR 682, SBD 090, SCR 690, SDG 938, SEK 752, SGD 702, SHP 654, SLE 925,
  SOS 706, SRD 968, SSP 728, STN 930, SVC 222, SYP 760, SZL 748, THB 764,
  TJS 972, TMT 934, TND 788, TOP 776, TRY 949, TTD 780, TWD 901, TZS 834,
  UAH 980, UGX 800, USD 840, UYU 858, UZS 860, VED 926, VES 928, VND 704,
  VUV 548, WST 882, XAF 950, XCD 951, XCG 532, XOF 952, XPF 953, YER 886,
  ZAR 710, ZMW 967, ZWG 924
`
  .trim()
  .split(/,\s+/)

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

  test("says which codes have digits to return", () => {
    expect(["EUR", "JPY", "KWD", "CLF", "BGN"].filter((code) => !hasCurrencyDigits(code))).toEqual(
      []
    )
    expect(["XAU", "XXX", "DEM", "ZZZ", "eur", ""].filter(hasCurrencyDigits)).toEqual([])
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
    const currencies = listSelectableCurrencies().map(
      ({ code, numericCode }) => `${code} ${numericCode}`
    )

    expect(currencies).toEqual(SELECTABLE_CURRENCIES)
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
