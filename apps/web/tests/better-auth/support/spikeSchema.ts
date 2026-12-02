import { type BetterAuthOptions } from "better-auth"
import { type DBFieldAttribute, getAuthTables, getSchema } from "better-auth/db"

import { generateDrizzleJson, generateMigration } from "drizzle-kit/api"

import { getTableColumns, sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  type PgColumn,
  type PgColumnBuilderBase,
  pgSchema,
  type PgTable,
  text,
  timestamp,
  uniqueIndex,
  type UpdateDeleteAction,
  uuid
} from "drizzle-orm/pg-core"

import { database } from "@/tests/integration/database"

export const SPIKE_SCHEMA_NAME = "auth_spike"

const spikeSchema = pgSchema(SPIKE_SCHEMA_NAME)

// Importing `drizzle-kit/api` assigns an enumerable `Array.prototype.random`, which every
// `for...in` over an array then visits. The `xpath` package `samlify` runs on iterates arrays that
// way, so while it stays enumerable samlify extracts no multi-attribute metadata element: the SSO
// plugin finds no IdP SingleSignOnService and no SP AssertionConsumerService. Production never
// loads `drizzle-kit/api`.
Object.defineProperty(Array.prototype, "random", { enumerable: false })

// Keyed by model name, the key the Drizzle adapter looks a model up by.
export type SpikeTables = Record<string, PgTable>

type AuthTable = ReturnType<typeof getAuthTables>[string]

type ResolveReference = (model: string, field: string) => PgColumn

// Typed structurally because Drizzle's `PgColumnBuilder` base type does not accept its concrete
// builders (its generics are invariant); each modifier returns the builder it was called on.
type ConstrainableColumn<Builder> = {
  notNull(): Builder
  unique(): Builder
  references(ref: () => PgColumn, actions: { onDelete: UpdateDeleteAction }): Builder
}

// The models Better Auth writes a deterministic id into. A single-use check keys its row by
// `encodeDeterministicId` over a SHA-256 digest of the guarded value and creates it with
// `forceAllowId`, so the primary key makes a second insert lose. Whenever
// `advanced.database.generateId` is a function that id is the base64url digest, not a UUID
// (`@better-auth/core` `get-id-field.mjs`), so a `uuid` column fails every such insert. The call
// sites: `verification` through `internalAdapter.reserveVerificationValue`, which the SSO plugin's
// SAML assertion-ID reservation, the DPoP proof replay store (`createDpopReplayStore`), SIWE's email
// claim and `revokeUnprovenAccountAccess` call; `oauthClientAssertion` through the OAuth provider's
// `private_key_jwt` assertion `jti` check. Production's `verifications.id` is `text` as well.
const DETERMINISTIC_ID_MODELS: ReadonlySet<string> = new Set([
  "verification",
  "oauthClientAssertion"
])

// Column types follow Better Auth's own Drizzle generator for Postgres
// (`@better-auth/drizzle-adapter`'s `generateDrizzleSchema`), so the tables are the ones an adopting
// change would generate, with two exceptions. Every id and every reference to one is `uuid`, as
// the instances generate ids with `randomUUID` the way `apps/web/lib/auth/index.ts` does, except
// the ids of `DETERMINISTIC_ID_MODELS`, which are `text`. That is stricter than production, which
// types the `users`, `organizations`, `members` and `invitations` ids `uuid` but the `sessions`,
// `accounts`, `verifications` and `two_factors` ids `text`, so a write fails here but not in
// production only when it brings its own non-UUID id. Every date is `timestamptz`, as
// `apps/web/database/schema/auth.ts` declares them, where the generator emits a timestamp without
// time zone. No column carries a database default, because the adapter writes each field's
// `defaultValue` on create.
export function buildSpikeTables(options: BetterAuthOptions): SpikeTables {
  const authTables = getAuthTables(options)
  const resolvedSchema = getSchema(options)
  const tables: SpikeTables = {}

  const resolveReference: ResolveReference = (model, field) => {
    const target = authTables[model]
    const table = target ? tables[target.modelName] : undefined
    const column = table && target ? getTableColumns(table)[columnName(target, field)] : undefined

    if (!column) throw new Error(`No spike column for the reference ${model}.${field}`)

    return column
  }

  for (const [model, authTable] of Object.entries(authTables)) {
    const columns: Record<string, PgColumnBuilderBase> = {
      id: DETERMINISTIC_ID_MODELS.has(model) ? text("id").primaryKey() : uuid("id").primaryKey()
    }
    const fieldIndexes: string[] = []

    for (const [key, field] of Object.entries(authTable.fields)) {
      const name = field.fieldName ?? key

      columns[name] = toColumn(name, field, resolveReference)

      if (field.index && !field.unique) fieldIndexes.push(name)
    }

    const tableIndexes = resolvedSchema[authTable.modelName]?.indexes ?? []

    tables[authTable.modelName] = spikeSchema.table(authTable.modelName, columns, (table) => [
      ...fieldIndexes.map((name) =>
        index(`${authTable.modelName}_${name}_idx`).on(requireColumn(table, name))
      ),
      ...tableIndexes.map((tableIndex) => {
        const [first, ...rest] = tableIndex.columns.map((name) => requireColumn(table, name))
        const builder = tableIndex.unique ? uniqueIndex(tableIndex.name) : index(tableIndex.name)

        return builder.on(first, ...rest)
      })
    ])
  }

  return tables
}

// Drops any schema an interrupted run left behind before creating, so one aborted suite cannot fail
// every run after it. The DDL comes from drizzle-kit, the generator production migrations use.
export async function createSpikeSchema(tableSets: SpikeTables[]): Promise<void> {
  const tables = Object.fromEntries(tableSets.flatMap((tableSet) => Object.entries(tableSet)))
  const statements = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson({ spikeSchema, ...tables })
  )

  await dropSpikeSchema()

  for (const statement of statements) {
    await database.execute(sql.raw(statement))
  }
}

export async function dropSpikeSchema(): Promise<void> {
  await database.execute(sql.raw(`DROP SCHEMA IF EXISTS "${SPIKE_SCHEMA_NAME}" CASCADE`))
}

function toColumn(
  name: string,
  field: DBFieldAttribute,
  resolveReference: ResolveReference
): PgColumnBuilderBase {
  const constrain = <Builder extends ConstrainableColumn<Builder>>(builder: Builder): Builder =>
    withConstraints(builder, field, resolveReference)

  if (field.references?.field === "id") return constrain(uuid(name))

  switch (field.type) {
    case "string":
      return constrain(text(name))
    case "boolean":
      return constrain(boolean(name))
    case "number":
      return field.bigint ? constrain(bigint(name, { mode: "number" })) : constrain(integer(name))
    case "date":
      return constrain(timestamp(name, { withTimezone: true, mode: "date" }))
    case "json":
      return constrain(jsonb(name))
    case "string[]":
      return constrain(text(name).array())
    case "number[]":
      return field.bigint
        ? constrain(bigint(name, { mode: "number" }).array())
        : constrain(integer(name).array())
    // A field typed as a list of literal values, which the generator also stores as text.
    default:
      return constrain(text(name))
  }
}

function withConstraints<Builder extends ConstrainableColumn<Builder>>(
  builder: Builder,
  field: DBFieldAttribute,
  resolveReference: ResolveReference
): Builder {
  let column = builder

  if (field.required) column = column.notNull()
  if (field.unique) column = column.unique()

  const reference = field.references

  if (!reference) return column

  return column.references(() => resolveReference(reference.model, reference.field), {
    onDelete: reference.onDelete ?? "cascade"
  })
}

function columnName(table: AuthTable, field: string): string {
  if (field === "id") return "id"

  return table.fields[field]?.fieldName ?? field
}

function requireColumn(table: Record<string, PgColumn>, name: string): PgColumn {
  const column = table[name]

  if (!column) throw new Error(`No spike column ${name}`)

  return column
}
