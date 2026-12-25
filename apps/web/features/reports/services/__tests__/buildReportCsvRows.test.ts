import { describe, expect, test } from "vitest"

import { serializeCsv } from "@remit/core"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { buildReportCsvRows, type ReportCsvHeaders } from "../buildReportCsvRows"
import { toReportResult, type ReportBucket, type ReportColumnId } from "../reportTable"

const COLUMNS: ReportColumnId[] = ["invoiceCount", "invoiced"]

const HEADERS: ReportCsvHeaders = {
  label: "Client",
  sublabel: "Detail",
  currency: "Currency",
  columns: ["Invoices", "Invoiced"],
  total: "Total"
}

function makeBucket(overrides: Partial<ReportBucket> = {}): ReportBucket {
  return {
    key: "client-a",
    label: "Client A",
    sublabel: null,
    currency: "EUR",
    cells: [
      { kind: "count", value: 1 },
      { kind: "money", cents: 123_450 }
    ],
    ...overrides
  }
}

describe("buildReportCsvRows", () => {
  test("writes only a header row when there is nothing to report", () => {
    const rows = buildReportCsvRows(toReportResult(COLUMNS, []), HEADERS)

    expect(rows).toEqual([["Client", "Detail", "Currency", "Invoices", "Invoiced"]])
  })

  test("writes money as a plain decimal with the currency in its own column", () => {
    const rows = buildReportCsvRows(toReportResult(COLUMNS, [makeBucket()]), HEADERS)

    expect(rows[1]).toEqual(["Client A", "", "EUR", "1", "1234.50"])
  })

  test.each([
    { currency: "JPY", amount: "500", total: "1000" },
    { currency: "KWD", amount: "1.250", total: "2.500" }
  ])("writes money with the decimals of $currency", ({ currency, amount, total }) => {
    const cells = [
      { kind: "count" as const, value: 1 },
      { kind: "money" as const, cents: toStoredAmount(amount, currency) }
    ]

    const rows = buildReportCsvRows(
      toReportResult(COLUMNS, [
        makeBucket({ currency, cells }),
        makeBucket({ key: "client-b", label: "Client B", currency, cells })
      ]),
      HEADERS
    )

    expect(rows.slice(1).map((row) => row[4])).toEqual([amount, amount, total])
  })

  test("writes a total beyond the largest amount there is instead of failing", () => {
    const largest = [
      { kind: "count" as const, value: 1 },
      { kind: "money" as const, cents: 9_007_199_254_740_991 }
    ]

    const rows = buildReportCsvRows(
      toReportResult(COLUMNS, [
        makeBucket({ cells: largest }),
        makeBucket({ key: "client-b", label: "Client B", cells: largest })
      ]),
      HEADERS
    )

    expect(rows[3]).toEqual(["Total", "", "EUR", "2", "180143985094819.82"])
  })

  test("writes a duration as decimal hours", () => {
    const rows = buildReportCsvRows(
      toReportResult(
        ["entryCount", "hours"],
        [
          makeBucket({
            cells: [
              { kind: "count", value: 1 },
              { kind: "duration", seconds: 5400 }
            ]
          })
        ]
      ),
      { ...HEADERS, columns: ["Entries", "Hours"] }
    )

    expect(rows[1]).toEqual(["Client A", "", "EUR", "1", "1.50"])
  })

  test("writes hours with two decimals whatever the currency of the row", () => {
    const rows = buildReportCsvRows(
      toReportResult(
        ["hours"],
        [
          makeBucket({ currency: "JPY", cells: [{ kind: "duration", seconds: 5400 }] }),
          makeBucket({ currency: "KWD", cells: [{ kind: "duration", seconds: 5400 }] })
        ]
      ),
      { ...HEADERS, columns: ["Hours"] }
    )

    expect(rows.slice(1).map((row) => [row[2], row[3]])).toEqual([
      ["JPY", "1.50"],
      ["JPY", "1.50"],
      ["KWD", "1.50"],
      ["KWD", "1.50"]
    ])
  })

  test("closes each currency with its own total row and never a combined one", () => {
    const rows = buildReportCsvRows(
      toReportResult(COLUMNS, [
        makeBucket({
          currency: "EUR",
          cells: [
            { kind: "count", value: 1 },
            { kind: "money", cents: 10_000 }
          ]
        }),
        makeBucket({
          currency: "USD",
          cells: [
            { kind: "count", value: 1 },
            { kind: "money", cents: 40_000 }
          ]
        })
      ]),
      HEADERS
    )

    expect(rows.filter((row) => row[0] === "Total")).toEqual([
      ["Total", "", "USD", "1", "400.00"],
      ["Total", "", "EUR", "1", "100.00"]
    ])
  })

  // The escaping itself belongs to `serializeCsv` and is round-tripped against an RFC 4180 reader in
  // packages/core/__tests__/csv.test.ts. What this pins is that the builder hands the helper raw values
  // and never pre-escapes or pre-formats them, which is the mistake that would defeat it.
  test("leaves a hostile label for the shared serializer to quote and neutralize", () => {
    const rows = buildReportCsvRows(
      toReportResult(COLUMNS, [makeBucket({ label: '=HYPERLINK("x"),Ltd' })]),
      HEADERS
    )

    expect(rows[1]?.[0]).toBe('=HYPERLINK("x"),Ltd')
    expect(serializeCsv([rows[1] ?? []])).toBe(`"'=HYPERLINK(""x""),Ltd",,EUR,1,1234.50`)
  })
})
