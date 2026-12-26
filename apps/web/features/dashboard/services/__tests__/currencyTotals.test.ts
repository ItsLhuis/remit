import { describe, expect, test } from "vitest"

import { type CurrencyTotal } from "@remit/core"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { getCurrencyTotal, resolvePrimaryCurrency } from "../currencyTotals"

describe("getCurrencyTotal", () => {
  const totals: CurrencyTotal[] = [
    { currency: "EUR", totalCents: 4500 },
    { currency: "USD", totalCents: 900 }
  ]

  test("returns the total recorded for the requested currency", () => {
    expect(getCurrencyTotal(totals, "USD")).toBe(900)
  })

  test("returns zero for a currency with nothing recorded", () => {
    expect(getCurrencyTotal(totals, "GBP")).toBe(0)
  })
})

describe("resolvePrimaryCurrency", () => {
  test("picks the currency carrying the most money across every bucket", () => {
    const primary = resolvePrimaryCurrency(
      [
        [{ currency: "EUR", totalCents: 1000 }],
        [
          { currency: "USD", totalCents: 900 },
          { currency: "EUR", totalCents: 400 }
        ]
      ],
      "GBP"
    )

    expect(primary).toEqual({ currency: "EUR", otherCurrencyCount: 1 })
  })

  test("picks 500 JPY over 400.00 EUR and 1.250 KWD", () => {
    const primary = resolvePrimaryCurrency(
      [
        [{ currency: "EUR", totalCents: toStoredAmount("400.00", "EUR") }],
        [
          { currency: "KWD", totalCents: toStoredAmount("1.250", "KWD") },
          { currency: "JPY", totalCents: toStoredAmount("500", "JPY") }
        ]
      ],
      "GBP"
    )

    expect(primary).toEqual({ currency: "JPY", otherCurrencyCount: 2 })
  })

  test("falls back to the instance default when no money is recorded at all", () => {
    expect(resolvePrimaryCurrency([[], []], "GBP")).toEqual({
      currency: "GBP",
      otherCurrencyCount: 0
    })
  })

  test("reports no other currencies when the instance holds only one", () => {
    const primary = resolvePrimaryCurrency([[{ currency: "EUR", totalCents: 1000 }]], "GBP")

    expect(primary.otherCurrencyCount).toBe(0)
  })
})
