import { describe, expect, test } from "vitest"

import { UnsafeAmountError } from "@remit/core"

import { readStoredAmount, StoredAmountError } from "../storedAmount"

function readFailure(value: number | string): unknown {
  try {
    return readStoredAmount(value)
  } catch (error) {
    return error
  }
}

describe("readStoredAmount", () => {
  test("reads the largest amount of either sign, as text or as a number", () => {
    expect(readStoredAmount("9007199254740991")).toBe(9_007_199_254_740_991)
    expect(readStoredAmount("-9007199254740991")).toBe(-9_007_199_254_740_991)
    expect(readStoredAmount(9_007_199_254_740_991)).toBe(9_007_199_254_740_991)
  })

  // An action answers an `UnsafeAmountError` with what to change in the form, and logs nothing.
  test.each(["9007199254740992", "-9007199254740992", "9223372036854775807", "1.5"])(
    "refuses %s with an error that no action takes for a typing mistake",
    (value) => {
      const failure = readFailure(value)

      expect(failure).toBeInstanceOf(StoredAmountError)
      expect(failure).not.toBeInstanceOf(UnsafeAmountError)
    }
  )

  // What 9007199254740993 is once `JSON.parse` has rounded it, in a row read through a relation.
  test("refuses an amount that was rounded before it is read", () => {
    const { amount } = JSON.parse('{"amount":9007199254740993}') as { amount: number }

    expect(readFailure(amount)).toBeInstanceOf(StoredAmountError)
  })
})
