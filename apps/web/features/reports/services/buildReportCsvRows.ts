import { formatCentsForFile, formatHundredthHours, toHundredthHours } from "@remit/core"

import { type ReportCell, type ReportResult } from "./reportTable"

export type ReportCsvHeaders = {
  label: string
  sublabel: string
  currency: string
  columns: string[]
  total: string
}

// Values are written machine-readable, not display-formatted, for the same reason
// features/expenses/services/buildExpenseCsvRows.ts writes its own: a locale-formatted "1.234,50 €"
// carries a decimal separator and a symbol that every spreadsheet imports as text, and a report
// exists to be summed. The currency is its own column so a mixed-currency export stays groupable
// after it leaves Remit — the rows are never combined here either.
//
// Each currency group contributes its rows and then its own total row, so the file reconciles per
// currency without the reader re-deriving it. Escaping is applied by `serializeCsv` in `@remit/core`.
export function buildReportCsvRows(result: ReportResult, headers: ReportCsvHeaders): string[][] {
  const headerRow = [headers.label, headers.sublabel, headers.currency, ...headers.columns]

  const body = result.groups.flatMap(({ currency, rows, totals }) => [
    ...rows.map((row) => [
      row.label,
      row.sublabel ?? "",
      currency,
      ...row.cells.map((cell) => toCsvCell(cell, currency))
    ]),
    [headers.total, "", currency, ...totals.map((cell) => toCsvCell(cell, currency))]
  ])

  return [headerRow, ...body]
}

function toCsvCell(cell: ReportCell, currency: string): string {
  if (cell.kind === "money") return formatCentsForFile(cell.cents, currency)
  if (cell.kind === "duration") return formatHundredthHours(toHundredthHours(cell.seconds))

  return String(cell.value)
}
