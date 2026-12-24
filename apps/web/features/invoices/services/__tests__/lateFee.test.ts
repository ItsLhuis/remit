import { describe, expect, test } from "vitest"

import {
  assessLateFee,
  calculateTotalWithLateFee,
  toLateFeePolicy,
  type LateFeeCandidate,
  type LateFeePolicy,
  type LateFeePolicyRow
} from "../lateFee"

const NOW = new Date("2026-08-20T12:00:00.000Z")

function makeInvoice(overrides?: Partial<LateFeeCandidate>): LateFeeCandidate {
  return {
    status: "sent",
    currency: "EUR",
    dueDate: new Date("2026-08-10T00:00:00.000Z"),
    paidAt: null,
    totalCents: 100_000,
    amountPaidCents: 0,
    creditedCents: 0,
    lateFeeCents: null,
    ...overrides
  }
}

function makePercentagePolicy(overrides?: Partial<Extract<LateFeePolicy, { kind: "percentage" }>>) {
  return {
    enabled: true,
    currency: "EUR",
    kind: "percentage",
    percentage: "5",
    graceDays: 0,
    maxCents: null,
    ...overrides
  } satisfies LateFeePolicy
}

function makeFixedPolicy(overrides?: Partial<Extract<LateFeePolicy, { kind: "fixed" }>>) {
  return {
    enabled: true,
    currency: "EUR",
    kind: "fixed",
    amountCents: 4_000,
    graceDays: 0,
    maxCents: null,
    ...overrides
  } satisfies LateFeePolicy
}

function makePolicyRow(overrides?: Partial<LateFeePolicyRow>): LateFeePolicyRow {
  return {
    defaultCurrency: "EUR",
    lateFeeEnabled: true,
    lateFeeType: "percentage",
    lateFeePercentage: "5.00",
    lateFeeAmountCents: null,
    lateFeeGraceDays: 0,
    lateFeeMaxCents: null,
    ...overrides
  }
}

describe("toLateFeePolicy", () => {
  test("reports the policy off when no settings row exists", () => {
    expect(toLateFeePolicy(null)).toEqual({ enabled: false })
  })

  test("reports the policy off when the switch is off even though an amount is configured", () => {
    const row = makePolicyRow({ lateFeeEnabled: false })

    expect(toLateFeePolicy(row)).toEqual({ enabled: false })
  })

  test("reads the percentage without the zeros its column pads when the type is percentage", () => {
    const row = makePolicyRow({ lateFeePercentage: "7.50", lateFeeGraceDays: 3 })

    expect(toLateFeePolicy(row)).toEqual({
      enabled: true,
      currency: "EUR",
      kind: "percentage",
      percentage: "7.5",
      graceDays: 3,
      maxCents: null
    })
  })

  test("reads the flat amount when the type is fixed", () => {
    const row = makePolicyRow({
      defaultCurrency: "USD",
      lateFeeType: "fixed",
      lateFeePercentage: null,
      lateFeeAmountCents: 4_000,
      lateFeeMaxCents: 10_000
    })

    expect(toLateFeePolicy(row)).toEqual({
      enabled: true,
      currency: "USD",
      kind: "fixed",
      amountCents: 4_000,
      graceDays: 0,
      maxCents: 10_000
    })
  })

  test("reports the policy off when the type names an amount column that is null", () => {
    const row = makePolicyRow({ lateFeePercentage: null })

    expect(toLateFeePolicy(row)).toEqual({ enabled: false })
  })
})

describe("assessLateFee", () => {
  test("charges nothing when the policy is off", () => {
    expect(assessLateFee(makeInvoice(), { enabled: false }, NOW)).toEqual({
      charge: false,
      reason: "policy_off"
    })
  })

  test("charges a percentage of the outstanding balance once the due date has passed", () => {
    const result = assessLateFee(makeInvoice(), makePercentagePolicy(), NOW)

    expect(result).toEqual({ charge: true, feeCents: 5_000, daysLate: 10 })
  })

  test("charges the flat amount when the policy is fixed", () => {
    expect(assessLateFee(makeInvoice(), makeFixedPolicy(), NOW)).toEqual({
      charge: true,
      feeCents: 4_000,
      daysLate: 10
    })
  })

  test("prices the percentage on what is still owed rather than on the face value", () => {
    const invoice = makeInvoice({ amountPaidCents: 80_000 })

    const result = assessLateFee(invoice, makePercentagePolicy(), NOW)

    expect(result).toEqual({ charge: true, feeCents: 1_000, daysLate: 10 })
  })

  test("prices the percentage net of the credit notes issued against the invoice", () => {
    const invoice = makeInvoice({ amountPaidCents: 50_000, creditedCents: 30_000 })

    const result = assessLateFee(invoice, makePercentagePolicy(), NOW)

    expect(result).toEqual({ charge: true, feeCents: 1_000, daysLate: 10 })
  })

  test("charges nothing on an invoice its credit notes and payments already cover", () => {
    const invoice = makeInvoice({ amountPaidCents: 70_000, creditedCents: 30_000 })

    const result = assessLateFee(invoice, makePercentagePolicy(), NOW)

    expect(result).toEqual({ charge: false, reason: "nothing_outstanding" })
  })

  test("rounds the percentage to whole cents exactly once", () => {
    const invoice = makeInvoice({ totalCents: 3_333 })

    const result = assessLateFee(invoice, makePercentagePolicy({ percentage: "7.5" }), NOW)

    expect(result).toEqual({ charge: true, feeCents: 250, daysLate: 10 })
  })

  test("prices a percentage that floats round down to the cent above", () => {
    const invoice = makeInvoice({ totalCents: 3_000 })

    const result = assessLateFee(invoice, makePercentagePolicy({ percentage: "1.15" }), NOW)

    expect(result).toEqual({ charge: true, feeCents: 35, daysLate: 10 })
  })

  test("charges nothing on the last day of the grace period", () => {
    const policy = makePercentagePolicy({ graceDays: 10 })

    expect(assessLateFee(makeInvoice(), policy, NOW)).toEqual({
      charge: false,
      reason: "within_grace"
    })
  })

  test("charges on the day after the grace period ends", () => {
    const policy = makePercentagePolicy({ graceDays: 9 })

    expect(assessLateFee(makeInvoice(), policy, NOW)).toEqual({
      charge: true,
      feeCents: 5_000,
      daysLate: 10
    })
  })

  test("charges nothing on the due date itself when no grace is configured", () => {
    const invoice = makeInvoice({ dueDate: new Date("2026-08-20T00:00:00.000Z") })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: false,
      reason: "within_grace"
    })
  })

  test("clamps the fee to the configured cap", () => {
    const policy = makePercentagePolicy({ maxCents: 2_500 })

    expect(assessLateFee(makeInvoice(), policy, NOW)).toEqual({
      charge: true,
      feeCents: 2_500,
      daysLate: 10
    })
  })

  test("charges nothing on an invoice that already carries a fee", () => {
    const invoice = makeInvoice({ lateFeeCents: 5_000 })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: false,
      reason: "already_assessed"
    })
  })

  test("charges nothing on an invoice whose fee was waived to zero", () => {
    const invoice = makeInvoice({ lateFeeCents: 0 })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: false,
      reason: "already_assessed"
    })
  })

  test("charges nothing on a draft", () => {
    const invoice = makeInvoice({ status: "draft" })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: false,
      reason: "not_issued"
    })
  })

  test("charges nothing on a settled invoice", () => {
    const invoice = makeInvoice({
      status: "paid",
      paidAt: new Date("2026-08-15T00:00:00.000Z"),
      amountPaidCents: 100_000
    })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: false,
      reason: "settled"
    })
  })

  test("charges nothing when the invoice has no due date", () => {
    const invoice = makeInvoice({ dueDate: null })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: false,
      reason: "no_due_date"
    })
  })

  test("charges nothing when the balance is already covered", () => {
    const invoice = makeInvoice({ amountPaidCents: 100_000 })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: false,
      reason: "nothing_outstanding"
    })
  })

  test("charges nothing when the total is zero", () => {
    const invoice = makeInvoice({ totalCents: 0 })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: false,
      reason: "nothing_outstanding"
    })
  })

  test("charges nothing when the percentage prices below half a cent", () => {
    const invoice = makeInvoice({ totalCents: 4 })

    expect(assessLateFee(invoice, makePercentagePolicy({ percentage: "5" }), NOW)).toEqual({
      charge: false,
      reason: "rounds_to_zero"
    })
  })

  test("charges nothing when the cap is zero", () => {
    const policy = makePercentagePolicy({ maxCents: 0 })

    expect(assessLateFee(makeInvoice(), policy, NOW)).toEqual({
      charge: false,
      reason: "rounds_to_zero"
    })
  })

  test("charges a percentage with no cap when the invoice is in another currency", () => {
    const invoice = makeInvoice({ currency: "USD" })

    expect(assessLateFee(invoice, makePercentagePolicy(), NOW)).toEqual({
      charge: true,
      feeCents: 5_000,
      daysLate: 10
    })
  })

  test("charges nothing when a fixed fee meets an invoice in another currency", () => {
    const invoice = makeInvoice({ currency: "USD" })

    expect(assessLateFee(invoice, makeFixedPolicy(), NOW)).toEqual({
      charge: false,
      reason: "fixed_fee_other_currency"
    })
  })

  test("charges nothing when a capped percentage meets an invoice in another currency", () => {
    const invoice = makeInvoice({ currency: "USD" })
    const policy = makePercentagePolicy({ maxCents: 10_000 })

    expect(assessLateFee(invoice, policy, NOW)).toEqual({
      charge: false,
      reason: "capped_fee_other_currency"
    })
  })

  test("reports another reason first when an invoice in another currency has one", () => {
    const withinGrace = makeInvoice({ currency: "USD" })
    const tooSmall = makeInvoice({ currency: "USD", totalCents: 4 })

    expect(assessLateFee(withinGrace, makeFixedPolicy({ graceDays: 10 }), NOW)).toEqual({
      charge: false,
      reason: "within_grace"
    })
    expect(assessLateFee(tooSmall, makePercentagePolicy({ maxCents: 10_000 }), NOW)).toEqual({
      charge: false,
      reason: "rounds_to_zero"
    })
  })
})

describe("calculateTotalWithLateFee", () => {
  test("adds the fee when the invoice carries none", () => {
    expect(calculateTotalWithLateFee({ totalCents: 100_000, lateFeeCents: null }, 5_000)).toBe(
      105_000
    )
  })

  test("replaces the fee when the invoice carries one", () => {
    expect(calculateTotalWithLateFee({ totalCents: 105_000, lateFeeCents: 5_000 }, 2_000)).toBe(
      102_000
    )
  })

  test("reaches the largest amount there is and refuses anything above it", () => {
    const invoice = { totalCents: 9_007_199_254_740_990, lateFeeCents: null }

    expect(calculateTotalWithLateFee(invoice, 1)).toBe(9_007_199_254_740_991)
    expect(calculateTotalWithLateFee(invoice, 2)).toBeNull()
    expect(calculateTotalWithLateFee(invoice, 3)).toBeNull()
  })

  test("refuses a typed fee that is too large to hold by itself", () => {
    const invoice = { totalCents: 5_000, lateFeeCents: 5_000 }

    expect(calculateTotalWithLateFee(invoice, 9_007_199_254_740_992)).toBeNull()
    expect(calculateTotalWithLateFee(invoice, Infinity)).toBeNull()
  })
})
