import { getTableColumns, getTableName, is } from "drizzle-orm"
import { PgTable } from "drizzle-orm/pg-core"

import { expect, test, vi } from "vitest"

import * as schema from "@/database/schema"

// `database/schema/helpers.ts` reads the encryption key from `lib/config/env` at load, and that
// module exits the process when the environment is unset.
vi.mock("@/lib/config/env", () => ({
  env: { REMIT_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64") }
}))

function listAmountColumns() {
  const tables = Object.values(schema).filter((value) => is(value, PgTable))

  return tables.flatMap((table) =>
    Object.values(getTableColumns(table))
      .filter((column) => column.name.endsWith("_cents"))
      .map((column) => ({ column, at: `${getTableName(table)}.${column.name}` }))
  )
}

function isRefused(work: () => unknown): boolean {
  try {
    work()

    return false
  } catch {
    return true
  }
}

// Checked by what a column does, not by its class, because the builders of Drizzle also make a
// `bigint` of the same SQL type, which gives the nearest number instead of failing.
test("every amount column refuses to read and to write what a number cannot hold", () => {
  const columns = listAmountColumns()

  const unguarded = columns
    .filter(
      ({ column }) =>
        !isRefused(() => column.mapFromDriverValue("9007199254740992")) ||
        !isRefused(() => column.mapToDriverValue(9_007_199_254_740_992))
    )
    .map(({ at }) => at)

  expect(columns).not.toHaveLength(0)
  expect(unguarded).toEqual([])
})

test("every amount column is a bigint that reads and writes the largest amount", () => {
  for (const { column, at } of listAmountColumns()) {
    expect([at, column.getSQLType()]).toEqual([at, "bigint"])
    expect(column.mapFromDriverValue("9007199254740991")).toBe(9_007_199_254_740_991)
    expect(column.mapToDriverValue(9_007_199_254_740_991)).toBe(9_007_199_254_740_991)
  }
})
