import { readdirSync } from "node:fs"
import { readFile } from "node:fs/promises"

import type postgres from "postgres"

import { expect } from "vitest"

const MIGRATIONS = new URL("../../../drizzle/migrations/", import.meta.url)

export type Catalog = {
  columns: string[]
  notNullColumns: string[]
  primaryKey: string[]
  indexes: string[]
  checks: string[]
  foreignKeys: string[]
  sequence: string | null
  triggers: string[]
}

export async function readCatalog(sql: postgres.Sql | postgres.TransactionSql, schema: string) {
  const table = `"${schema}"."audit_logs"`
  const columns = await sql<{ name: string; not_null: boolean }[]>`
    SELECT attname AS name, attnotnull AS not_null
    FROM pg_attribute
    WHERE attrelid = ${table}::regclass AND attnum > 0 AND NOT attisdropped
  `
  const constraints = await sql<{ name: string; type: string; columns: string[] }[]>`
    SELECT conname AS name, contype::text AS type,
      ARRAY(
        SELECT attname::text FROM pg_attribute
        WHERE attrelid = conrelid AND attnum = ANY (conkey) ORDER BY attnum
      ) AS columns
    FROM pg_constraint
    WHERE conrelid = ${table}::regclass
  `
  const indexes = await sql<{ name: string }[]>`
    SELECT indexrelid::regclass::text AS name
    FROM pg_index
    WHERE indrelid = ${table}::regclass AND NOT indisprimary
  `
  const [sequence] = await sql<{ name: string | null }[]>`
    SELECT pg_get_serial_sequence(${table}, 'seq') AS name
  `
  const triggers = await sql<{ name: string }[]>`
    SELECT tgname AS name FROM pg_trigger WHERE tgrelid = ${table}::regclass AND NOT tgisinternal
  `
  const named = (type: string) =>
    constraints.filter((constraint) => constraint.type === type).map((row) => row.name)

  return {
    columns: columns.map((column) => column.name).sort(),
    notNullColumns: columns
      .filter((column) => column.not_null)
      .map((column) => column.name)
      .sort(),
    primaryKey: constraints
      .filter((constraint) => constraint.type === "p")
      .flatMap((constraint) => [constraint.name, ...constraint.columns]),
    indexes: indexes.map((index) => index.name.replace(`${schema}.`, "")).sort(),
    checks: named("c").sort(),
    foreignKeys: named("f").sort(),
    sequence: sequence?.name?.replace(`${schema}.`, "") ?? null,
    triggers: triggers.map((trigger) => trigger.name).sort()
  } satisfies Catalog
}

type SnapshotColumn = {
  name: string
  primaryKey: boolean
  notNull: boolean
  identity?: { name: string }
}

type SnapshotTable = {
  columns: Record<string, SnapshotColumn>
  indexes: Record<string, unknown>
  foreignKeys: Record<string, unknown>
  compositePrimaryKeys: Record<string, unknown>
  checkConstraints: Record<string, unknown>
}

// The latest snapshot is what the next generated migration diffs from, so the table must carry its
// names. The triggers are not in it: Drizzle cannot declare them, and the migrations that create
// them are hand-written.
export async function readSnapshotCatalog(): Promise<Catalog> {
  const latest = readdirSync(new URL("meta/", MIGRATIONS))
    .filter((name) => name.endsWith("_snapshot.json"))
    .sort()
    .at(-1)

  if (!latest) throw new Error("No migration snapshot found")

  const snapshot = JSON.parse(await readFile(new URL(`meta/${latest}`, MIGRATIONS), "utf8")) as {
    tables: Record<string, SnapshotTable>
  }
  const table = snapshot.tables["public.audit_logs"]

  if (!table) throw new Error(`${latest} has no audit_logs table`)

  const columns = Object.values(table.columns)
  const primary = columns.filter((column) => column.primaryKey).map((column) => column.name)

  expect(Object.keys(table.compositePrimaryKeys)).toEqual([])

  return {
    columns: columns.map((column) => column.name).sort(),
    notNullColumns: columns
      .filter((column) => column.notNull || column.primaryKey)
      .map((column) => column.name)
      .sort(),
    primaryKey: ["audit_logs_pkey", ...primary],
    indexes: Object.keys(table.indexes).sort(),
    checks: Object.keys(table.checkConstraints).sort(),
    foreignKeys: Object.keys(table.foreignKeys).sort(),
    sequence: columns.flatMap((column) => column.identity?.name ?? [])[0] ?? null,
    triggers: [
      "audit_logs_hold_transaction_id",
      "audit_logs_no_delete",
      "audit_logs_no_truncate",
      "audit_logs_no_update",
      "audit_logs_stamp_insert"
    ].sort()
  }
}
