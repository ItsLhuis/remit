import { getTableColumns } from "drizzle-orm"

import { expect, test } from "vitest"

import { auditLogs } from "@/database/schema/auditLogs"

import {
  AUDIT_ROW_ENCODED_COLUMNS,
  AUDIT_ROW_EXCLUDED_COLUMNS,
  CURRENT_AUDIT_ROW_ENCODING_VERSION
} from "../services/encoding"

// Lives outside `services/` because it reads the Drizzle table, which the pure services may not
// import, and takes the table from its own file because the schema barrel loads the environment.
const tableColumns = Object.values(getTableColumns(auditLogs)).map((column) => column.name)

const encodedColumns = AUDIT_ROW_ENCODED_COLUMNS[CURRENT_AUDIT_ROW_ENCODING_VERSION]

test("every audit_logs column is encoded by the current version or listed as excluded", () => {
  const accountedFor = new Set([...encodedColumns, ...AUDIT_ROW_EXCLUDED_COLUMNS])

  expect(tableColumns.filter((column) => !accountedFor.has(column))).toEqual([])
})

test("the encoding names only columns the table has, each once", () => {
  const named = [...encodedColumns, ...AUDIT_ROW_EXCLUDED_COLUMNS]

  expect(named.filter((column) => !tableColumns.includes(column))).toEqual([])
  expect(new Set(named).size).toBe(named.length)
})
