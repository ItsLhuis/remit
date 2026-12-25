import { describe, expect, test, vi } from "vitest"

import { planDefaultCurrencyChange, type FollowingClient } from "../planDefaultCurrencyChange"

vi.mock("@remit/core", async (importOriginal) => {
  const { withIsoRescale } = await import("@/tests/support/isoRescale")

  return withIsoRescale(await importOriginal<typeof import("@remit/core")>())
})

const DELETED_AT = new Date("2026-08-05T09:00:00.000Z")

const unset = { defaultHourlyRateCents: null, lateFeeAmountCents: null, lateFeeMaxCents: null }

function makeClient(overrides?: Partial<FollowingClient>): FollowingClient {
  return {
    id: "client",
    name: "Acme",
    defaultHourlyRateCents: null,
    deletedAt: null,
    ...overrides
  }
}

describe("planDefaultCurrencyChange", () => {
  test("keeps the number of every amount in a currency with fewer decimals", () => {
    const amounts = {
      defaultHourlyRateCents: 5000,
      lateFeeAmountCents: 4000,
      lateFeeMaxCents: 2500
    }
    const clients = [
      makeClient({ id: "rated", defaultHourlyRateCents: 6000 }),
      makeClient({ id: "trashed", defaultHourlyRateCents: 4500, deletedAt: DELETED_AT }),
      makeClient({ id: "free", defaultHourlyRateCents: 0 }),
      makeClient({ id: "unrated" })
    ]

    expect(planDefaultCurrencyChange(amounts, clients, { from: "EUR", to: "JPY" })).toEqual({
      outcome: "convertible",
      amounts: { defaultHourlyRateCents: 50, lateFeeAmountCents: 40, lateFeeMaxCents: 25 },
      changedFields: ["defaultHourlyRateCents", "lateFeeAmountCents", "lateFeeMaxCents"],
      clientRates: [
        { id: "rated", defaultHourlyRateCents: 60 },
        { id: "trashed", defaultHourlyRateCents: 45 }
      ]
    })
  })

  test("keeps the number of every amount in a currency with more decimals", () => {
    const amounts = { ...unset, lateFeeMaxCents: 2550 }
    const clients = [makeClient({ defaultHourlyRateCents: 5000 })]

    expect(planDefaultCurrencyChange(amounts, clients, { from: "EUR", to: "KWD" })).toEqual({
      outcome: "convertible",
      amounts: { ...unset, lateFeeMaxCents: 25_500 },
      changedFields: ["lateFeeMaxCents"],
      clientRates: [{ id: "client", defaultHourlyRateCents: 50_000 }]
    })
  })

  test("changes no stored amount between currencies with the same decimals", () => {
    const amounts = { ...unset, defaultHourlyRateCents: 4950 }
    const clients = [makeClient({ defaultHourlyRateCents: 4950 })]

    expect(planDefaultCurrencyChange(amounts, clients, { from: "EUR", to: "USD" })).toEqual({
      outcome: "convertible",
      amounts,
      changedFields: [],
      clientRates: []
    })
  })

  test.each([
    { kind: "defaultHourlyRateCents" },
    { kind: "lateFeeAmountCents" },
    { kind: "lateFeeMaxCents" }
  ])("names $kind when the new currency has no form for it", ({ kind }) => {
    const amounts = { ...unset, [kind]: 4950 }

    expect(planDefaultCurrencyChange(amounts, [], { from: "EUR", to: "JPY" })).toEqual({
      outcome: "inconvertible",
      amount: { kind }
    })
  })

  test.each([
    { name: "a client", deletedAt: null, inTrash: false },
    { name: "a client in the trash", deletedAt: DELETED_AT, inTrash: true }
  ])("names $name whose rate the new currency has no form for", ({ deletedAt, inTrash }) => {
    const clients = [
      makeClient({ id: "convertible", defaultHourlyRateCents: 5000 }),
      makeClient({ name: "Refused", defaultHourlyRateCents: 4950, deletedAt })
    ]

    expect(planDefaultCurrencyChange(unset, clients, { from: "EUR", to: "JPY" })).toEqual({
      outcome: "inconvertible",
      amount: { kind: "clientRate", client: "Refused", inTrash }
    })
  })

  test("names an amount that would be too large in the new currency", () => {
    const amounts = { ...unset, lateFeeAmountCents: Number.MAX_SAFE_INTEGER }

    expect(planDefaultCurrencyChange(amounts, [], { from: "EUR", to: "KWD" })).toEqual({
      outcome: "inconvertible",
      amount: { kind: "lateFeeAmountCents" }
    })
  })
})
