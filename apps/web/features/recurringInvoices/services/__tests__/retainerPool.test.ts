import { describe, expect, test } from "vitest"

import { UnsafeAmountError } from "@remit/core"

import { calculateRetainerUsage, toRetainerTerms } from "../retainerPool"

const terms = { includedHours: 10, overageRateCents: 8500 }

describe("within the pool", () => {
  test("bills nothing and reports the remaining hours", () => {
    const usage = calculateRetainerUsage(terms, 21_600)

    expect(usage.consumedHours).toBe(6)
    expect(usage.remainingHours).toBe(4)
    expect(usage.overageHundredthHours).toBe(0)
    expect(usage.overageCents).toBe(0)
    expect(usage.exhausted).toBe(false)
  })

  test("reports a full pool when nothing has been consumed", () => {
    const usage = calculateRetainerUsage(terms, 0)

    expect(usage.remainingHours).toBe(10)
    expect(usage.exhausted).toBe(false)
  })

  test("clamps a negative consumption to zero", () => {
    const usage = calculateRetainerUsage(terms, -60)

    expect(usage.consumedHours).toBe(0)
    expect(usage.remainingHours).toBe(10)
  })
})

describe("exhaustion", () => {
  test("reports exhaustion when the pool is consumed exactly", () => {
    const usage = calculateRetainerUsage(terms, 36_000)

    expect(usage.exhausted).toBe(true)
    expect(usage.remainingHours).toBe(0)
    expect(usage.overageCents).toBe(0)
  })

  test("reports exhaustion once consumption passes the pool", () => {
    const usage = calculateRetainerUsage(terms, 36_001)

    expect(usage.exhausted).toBe(true)
  })

  test("reports a zero-hour pool as exhausted immediately", () => {
    const usage = calculateRetainerUsage({ includedHours: 0, overageRateCents: 5000 }, 0)

    expect(usage.exhausted).toBe(true)
  })
})

describe("overage", () => {
  test("bills only the hours beyond the pool", () => {
    const usage = calculateRetainerUsage(terms, 45_000)

    expect(usage.overageHundredthHours).toBe(250)
    expect(usage.overageCents).toBe(21_250)
    expect(usage.remainingHours).toBe(0)
  })

  // Twenty minutes are 0.33 of an hour on the line, so the amount is 0.33 × 85.00 and not a third
  // of 85.00: a client who multiplies the line has to arrive at its total.
  test("prices the hours that the line shows", () => {
    const usage = calculateRetainerUsage({ includedHours: 0, overageRateCents: 8500 }, 1200)

    expect(usage.overageHundredthHours).toBe(33)
    expect(usage.overageCents).toBe(2805)
  })

  // 1.75 × 33.33 is 58.3275.
  test("rounds an amount that is no whole number of cents", () => {
    const usage = calculateRetainerUsage({ includedHours: 0, overageRateCents: 3333 }, 6300)

    expect(usage.overageHundredthHours).toBe(175)
    expect(usage.overageCents).toBe(5833)
  })

  // Half a hundredth of an hour is 18 seconds.
  test("bills nothing for less than half a hundredth of an hour", () => {
    const below = calculateRetainerUsage(terms, 36_017)
    const half = calculateRetainerUsage(terms, 36_018)

    expect(below).toMatchObject({ overageHundredthHours: 0, overageCents: 0, exhausted: true })
    expect(half).toMatchObject({ overageHundredthHours: 1, overageCents: 85 })
  })

  test("bills nothing when the overage rate is zero", () => {
    const usage = calculateRetainerUsage({ includedHours: 2, overageRateCents: 0 }, 32_400)

    expect(usage.overageHundredthHours).toBe(700)
    expect(usage.overageCents).toBe(0)
  })

  test("refuses an amount too large to hold", () => {
    const priceless = { includedHours: 0, overageRateCents: 9_007_199_254_740_991 }

    expect(() => calculateRetainerUsage(priceless, 7200)).toThrow(UnsafeAmountError)
  })
})

describe("toRetainerTerms", () => {
  test("returns terms when both retainer columns are set", () => {
    expect(toRetainerTerms({ includedHours: 10, overageRateCents: 8500 })).toEqual(terms)
  })

  test("returns null when the schedule is not a retainer", () => {
    expect(toRetainerTerms({ includedHours: null, overageRateCents: null })).toBeNull()
  })

  test.each([
    { includedHours: 10, overageRateCents: null },
    { includedHours: null, overageRateCents: 8500 }
  ])("returns null for the half-configured pair %j", (schedule) => {
    expect(toRetainerTerms(schedule)).toBeNull()
  })
})
