import { describe, expect, test, vi } from "vitest"

import { resolveHourlyRate, type HourlyRateSources } from "../resolveHourlyRate"

// Rescales between the minor units ISO 4217 gives each currency, where a rate can fail to convert:
// 50.00 is 5000 in EUR, 50 in JPY and 50000 in KWD, and 49.50 has no form in JPY. `rescaleAmount`
// itself never fails while every currency is stored at one scale (`getAmountDigits`).
vi.mock("@remit/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@remit/core")>()

  return {
    ...core,
    rescaleAmount: (amount: number, { from, to }: { from: string; to: string }) => {
      const rescaled =
        (amount * 10 ** core.getCurrencyDigits(to)) / 10 ** core.getCurrencyDigits(from)

      return Number.isInteger(rescaled) ? rescaled : null
    }
  }
})

const RUNGS = ["entry", "task", "project", "client", "settings"] as const

type Rung = (typeof RUNGS)[number]

// A distinct rate per rung, so asserting on `rateCents` proves which rung answered and not merely
// that the returned `source` string was spelled correctly.
const RUNG_RATE_CENTS: Record<Rung, number> = {
  entry: 11_000,
  task: 12_000,
  project: 13_000,
  client: 14_000,
  settings: 15_000
}

const RUNG_PAIRS = RUNGS.flatMap((higher, index) =>
  RUNGS.slice(index + 1).map((lower) => ({ higher, lower }))
)

type Currencies = { project: string; client: string; settings: string }

const EUROS: Currencies = { project: "EUR", client: "EUR", settings: "EUR" }

function buildSources(
  rates: Partial<Record<Rung, number>>,
  currencies: Currencies = EUROS
): HourlyRateSources {
  return {
    currency: currencies.project,
    entry: { hourlyRateOverrideCents: rates.entry ?? null },
    task: { hourlyRateCents: rates.task ?? null },
    project: { hourlyRateCents: rates.project ?? null },
    client: { defaultHourlyRateCents: rates.client ?? null, currency: currencies.client },
    settings: { defaultHourlyRateCents: rates.settings ?? null, currency: currencies.settings }
  }
}

function ratesBelow(rung: Rung): Partial<Record<Rung, number>> {
  return Object.fromEntries(
    RUNGS.slice(RUNGS.indexOf(rung) + 1).map((lower) => [lower, RUNG_RATE_CENTS[lower]])
  )
}

describe("resolveHourlyRate", () => {
  test.each(RUNG_PAIRS)(
    "prefers the $higher rate over the $lower rate when both are set",
    ({ higher, lower }) => {
      const sources = buildSources({
        [higher]: RUNG_RATE_CENTS[higher],
        [lower]: RUNG_RATE_CENTS[lower]
      })

      const result = resolveHourlyRate(sources)

      expect(result).toEqual({
        outcome: "resolved",
        rateCents: RUNG_RATE_CENTS[higher],
        source: higher
      })
    }
  )

  test.each(RUNGS)("falls through to the %s rate when every higher rate is unset", (rung) => {
    const sources = buildSources({ [rung]: RUNG_RATE_CENTS[rung] })

    const result = resolveHourlyRate(sources)

    expect(result).toEqual({
      outcome: "resolved",
      rateCents: RUNG_RATE_CENTS[rung],
      source: rung
    })
  })

  test.each(RUNGS)("treats a zero rate on %s as set rather than as missing", (rung) => {
    const sources = buildSources({ ...ratesBelow(rung), [rung]: 0 })

    const result = resolveHourlyRate(sources)

    expect(result).toEqual({ outcome: "resolved", rateCents: 0, source: rung })
  })

  test("resolves to no rate when nothing is configured at any level", () => {
    const sources = buildSources({})

    const result = resolveHourlyRate(sources)

    expect(result).toEqual({ outcome: "resolved", rateCents: 0, source: "none" })
  })

  test("resolves to no rate when every source row is absent", () => {
    const result = resolveHourlyRate({
      currency: "EUR",
      entry: null,
      task: null,
      project: null,
      client: null,
      settings: null
    })

    expect(result).toEqual({ outcome: "resolved", rateCents: 0, source: "none" })
  })

  test.each([
    { rung: "client", currencies: { project: "JPY", client: "EUR", settings: "KWD" } },
    { rung: "settings", currencies: { project: "JPY", client: "KWD", settings: "EUR" } }
  ] as const)(
    "keeps the number of a $rung rate typed as 50.00 in EUR on a project in JPY",
    ({ rung, currencies }) => {
      const result = resolveHourlyRate(buildSources({ [rung]: 5_000 }, currencies))

      expect(result).toEqual({ outcome: "resolved", rateCents: 50, source: rung })
    }
  )

  test("keeps the number when the project's currency has more decimals", () => {
    const sources = buildSources(
      { client: 5_000 },
      { project: "KWD", client: "EUR", settings: "EUR" }
    )

    expect(resolveHourlyRate(sources)).toEqual({
      outcome: "resolved",
      rateCents: 50_000,
      source: "client"
    })
  })

  test.each(["client", "settings"] as const)(
    "reports a %s rate of 49.50 in EUR that JPY cannot hold",
    (rung) => {
      const sources = buildSources(
        { [rung]: 4_950 },
        { project: "JPY", client: "EUR", settings: "EUR" }
      )

      expect(resolveHourlyRate(sources)).toEqual({ outcome: "inconvertible", source: rung })
    }
  )

  test.each(["entry", "task", "project"] as const)(
    "leaves a %s rate as it is, whatever the currencies below it",
    (rung) => {
      const sources = buildSources(
        { [rung]: 1_250 },
        { project: "KWD", client: "EUR", settings: "JPY" }
      )

      expect(resolveHourlyRate(sources)).toEqual({
        outcome: "resolved",
        rateCents: 1_250,
        source: rung
      })
    }
  )

  test("ignores a lower rate that does not convert", () => {
    const sources = buildSources(
      { project: 60, client: 4_950, settings: 4_950 },
      { project: "JPY", client: "EUR", settings: "EUR" }
    )

    expect(resolveHourlyRate(sources)).toEqual({
      outcome: "resolved",
      rateCents: 60,
      source: "project"
    })
  })

  test("stops at a client rate of zero in another currency", () => {
    const sources = buildSources(
      { client: 0, settings: 4_950 },
      { project: "JPY", client: "EUR", settings: "EUR" }
    )

    expect(resolveHourlyRate(sources)).toEqual({
      outcome: "resolved",
      rateCents: 0,
      source: "client"
    })
  })
})
