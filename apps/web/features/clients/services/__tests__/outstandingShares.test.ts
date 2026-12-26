import { expect, test } from "vitest"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { getOutstandingShares } from "../outstandingShares"

test("gives 300 JPY and 100.00 EUR three quarters and one quarter", () => {
  const shares = getOutstandingShares([
    { currency: "JPY", totalCents: toStoredAmount("300", "JPY") },
    { currency: "EUR", totalCents: toStoredAmount("100.00", "EUR") }
  ])

  expect(shares).toEqual([75, 25])
})

test("gives nothing a share when nothing is owed", () => {
  expect(getOutstandingShares([{ currency: "EUR", totalCents: 0 }])).toEqual([0])
  expect(getOutstandingShares([])).toEqual([])
})
