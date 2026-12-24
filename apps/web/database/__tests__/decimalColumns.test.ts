import { getTableColumns, getTableName, is } from "drizzle-orm"
import { PgNumeric, PgTable } from "drizzle-orm/pg-core"

import { expect, test, vi } from "vitest"

import {
  PERCENTAGE_DECIMALS,
  PERCENTAGE_WHOLE_DIGITS,
  QUANTITY_DECIMALS,
  QUANTITY_WHOLE_DIGITS,
  UNIT_PRICE_DECIMALS,
  UNIT_PRICE_WHOLE_DIGITS
} from "@remit/core"

import * as schema from "@/database/schema"

// `database/schema/helpers.ts` reads the encryption key from `lib/config/env` at load, and that
// module exits the process when the environment is unset.
vi.mock("@/lib/config/env", () => ({
  env: { REMIT_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64") }
}))

const quantity = { wholeDigits: QUANTITY_WHOLE_DIGITS, decimals: QUANTITY_DECIMALS }
const unitPrice = { wholeDigits: UNIT_PRICE_WHOLE_DIGITS, decimals: UNIT_PRICE_DECIMALS }
const percentage = { wholeDigits: PERCENTAGE_WHOLE_DIGITS, decimals: PERCENTAGE_DECIMALS }

// PostgreSQL rounds a value with more decimals than its column keeps and refuses one with more
// digits, so the limits a form checks have to be those of the column. The columns are listed by
// hand: a new one has to state which value it holds.
const DECIMAL_COLUMNS = {
  "expenses.markup_percentage": percentage,
  "invoices.discount_percentage": percentage,
  "invoices.exchange_rate": { wholeDigits: 16, decimals: 12 },
  "line_items.discount_percentage": percentage,
  "line_items.quantity": quantity,
  "line_items.tax_percentage_snapshot": percentage,
  "line_items.unit_price": unitPrice,
  "proposals.discount_percentage": percentage,
  "settings.late_fee_percentage": percentage,
  "tax_rates.percentage": percentage
}

function readDecimalColumns() {
  const tables = Object.values(schema).filter((value) => is(value, PgTable))

  return Object.fromEntries(
    tables.flatMap((table) =>
      Object.values(getTableColumns(table))
        .filter((column) => is(column, PgNumeric))
        .map((column) => [
          `${getTableName(table)}.${column.name}`,
          { wholeDigits: (column.precision ?? 0) - (column.scale ?? 0), decimals: column.scale }
        ])
    )
  )
}

test("every decimal column holds exactly what a form accepts for it", () => {
  expect(readDecimalColumns()).toEqual(DECIMAL_COLUMNS)
})
