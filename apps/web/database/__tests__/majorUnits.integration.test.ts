import { sql } from "drizzle-orm"

import { expect, test, vi } from "vitest"

import { database } from "@/tests/integration/database"

import { toMajorUnitsSql } from "../majorUnits"

vi.mock("@remit/core", async (importOriginal) => {
  const { withIsoDigits } = await import("@/tests/support/isoRescale")

  return withIsoDigits(await importOriginal<typeof import("@remit/core")>())
})

// The largest is what the column can hold, far beyond what an amount may be: a sum in SQL can
// reach it, and a division would round its cents away.
test.each([
  { stored: "500", currency: "EUR", majorUnits: "5.00" },
  { stored: "500", currency: "JPY", majorUnits: "500" },
  { stored: "1250", currency: "KWD", majorUnits: "1.250" },
  { stored: "12345", currency: "CLF", majorUnits: "1.2345" },
  { stored: "9223372036854775807", currency: "EUR", majorUnits: "92233720368547758.07" }
])(
  "reads a stored $stored in $currency as $majorUnits when each currency has a scale of its own",
  async ({ stored, currency, majorUnits }) => {
    const amount = sql`${stored}::bigint`
    const result = await database.execute<{ exact: boolean }>(
      sql`select ${toMajorUnitsSql(amount, sql`${currency}::text`)} = ${majorUnits}::numeric as exact`
    )

    expect(result[0]?.exact).toBe(true)
  }
)
