import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"

import { eq, sql } from "drizzle-orm"

import type postgres from "postgres"

import { expect, test } from "vitest"

import { writeAudit } from "@/lib/audit"

import { auditLogs } from "@/database/schema"

import { client, database } from "@/tests/integration/database"

// The migration that expands `audit_logs` towards the principal shape. The suite's database is
// migrated before any row exists, so the legacy-rows test replays this file against a copy of the
// table as `0000_initial_schema.sql` and `0001_insert_only_guards.sql` left it.
const EXPAND_MIGRATION = new URL(
  "../../drizzle/migrations/0013_boring_sabretooth.sql",
  import.meta.url
)

const PROBE_SCHEMA = "audit_logs_expand_probe"

const NEW_COLUMNS = [
  "actor_type",
  "actor_id",
  "on_behalf_of_type",
  "on_behalf_of_id",
  "session_id",
  "auth_method",
  "actor_roles",
  "entity_id",
  "correlation_id"
]

type ColumnRow = { column_name: string; data_type: string; udt_name: string; is_nullable: string }

type MigratedRow = {
  event: string
  seq: string
  tx_id_is_current: boolean
  target_entity_id: string
  untouched: boolean
}

type ProbeResult = { rows: MigratedRow[]; updateFailure: string }

class RollbackProbe extends Error {
  constructor(readonly result: ProbeResult) {
    super("Rolled back the expand probe")
  }
}

test("adds the principal and ordering columns as nullable, with target_entity_id as text", async () => {
  const columns = await client<ColumnRow[]>`
    SELECT column_name, data_type, udt_name, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'audit_logs'
  `
  const byName = new Map(columns.map((column) => [column.column_name, column]))

  expect(NEW_COLUMNS.map((name) => [name, byName.get(name)?.is_nullable])).toEqual(
    NEW_COLUMNS.map((name) => [name, "YES"])
  )
  expect(byName.get("actor_type")?.udt_name).toBe("audit_actor_type")
  expect(byName.get("actor_roles")?.udt_name).toBe("_text")
  expect(byName.get("tx_id")?.udt_name).toBe("xid8")
  expect(byName.get("seq")?.data_type).toBe("bigint")
  expect(byName.get("target_entity_id")?.data_type).toBe("text")
})

test("keeps legacy rows and fills seq and tx_id for them when the expand migration applies", async () => {
  const statements = (await readFile(EXPAND_MIGRATION, "utf8"))
    .split("--> statement-breakpoint")
    .map((statement) => statement.replaceAll('"public".', `"${PROBE_SCHEMA}".`).trim())
    .filter(Boolean)

  const result = await probeInRolledBackTransaction(async (transaction) => {
    await transaction.unsafe(`CREATE SCHEMA ${PROBE_SCHEMA}`)
    await transaction.unsafe(`SET LOCAL search_path TO ${PROBE_SCHEMA}, public`)
    await transaction.unsafe(`
      CREATE TABLE audit_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        event text NOT NULL,
        actor_user_id uuid,
        actor_role public.member_role,
        target_entity_type text,
        target_entity_id uuid,
        metadata jsonb,
        ip_address text,
        user_agent text,
        created_at timestamp with time zone DEFAULT now() NOT NULL
      )
    `)
    await transaction.unsafe(`
      CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION public.insert_only_guard()
    `)
    await transaction.unsafe(`
      INSERT INTO audit_logs (event, target_entity_type, target_entity_id, metadata)
      SELECT 'legacy.' || n, 'invoice', ('00000000-0000-4000-8000-00000000000' || n)::uuid,
        jsonb_build_object('n', n)
      FROM generate_series(1, 3) AS n
    `)

    for (const statement of statements) await transaction.unsafe(statement)

    const rows = await transaction.unsafe<MigratedRow[]>(`
      SELECT event, seq::text AS seq, tx_id = pg_current_xact_id() AS tx_id_is_current,
        target_entity_id,
        num_nulls(${NEW_COLUMNS.join(", ")}) = ${NEW_COLUMNS.length} AS untouched
      FROM audit_logs
      ORDER BY event
    `)
    const updateFailure = await captureRejection(
      transaction.savepoint((savepoint) => savepoint.unsafe("UPDATE audit_logs SET event = 'x'"))
    )

    return { rows: [...rows], updateFailure }
  })

  expect(result.rows).toEqual([
    expect.objectContaining({
      event: "legacy.1",
      target_entity_id: "00000000-0000-4000-8000-000000000001"
    }),
    expect.objectContaining({
      event: "legacy.2",
      target_entity_id: "00000000-0000-4000-8000-000000000002"
    }),
    expect.objectContaining({
      event: "legacy.3",
      target_entity_id: "00000000-0000-4000-8000-000000000003"
    })
  ])
  expect(new Set(result.rows.map((row) => row.seq)).size).toBe(3)
  expect(result.rows.every((row) => row.tx_id_is_current && row.untouched)).toBe(true)
  expect(result.updateFailure).toMatch(
    /audit_logs is insert-only: UPDATE operations are not permitted/
  )
})

test("rejects the statement when an entry written after the expand is updated", async () => {
  const event = `probe.${randomUUID()}`

  await writeAudit(event, { targetEntityType: "invoice", targetEntityId: randomUUID() })

  const [entry] = await database
    .select({ seq: auditLogs.seq, txId: auditLogs.txId })
    .from(auditLogs)
    .where(eq(auditLogs.event, event))
  const failure = await captureRejection(
    database.update(auditLogs).set({ event: "probe.rewritten" }).where(eq(auditLogs.event, event))
  )
  const [unchanged] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(eq(auditLogs.event, event))

  expect(entry).toEqual({ seq: expect.any(Number), txId: expect.stringMatching(/^\d+$/) })
  expect(failure).toMatch(/audit_logs is insert-only: UPDATE operations are not permitted/)
  expect(unchanged?.count).toBe(1)
})

// The probe runs inside one transaction that is always rolled back, so the scratch schema, its enum
// and its table never outlive the test, and the shared suite database is left as it was.
async function probeInRolledBackTransaction(
  probe: (transaction: postgres.TransactionSql) => Promise<ProbeResult>
): Promise<ProbeResult> {
  try {
    await client.begin(async (transaction) => {
      throw new RollbackProbe(await probe(transaction))
    })
  } catch (error) {
    if (error instanceof RollbackProbe) return error.result

    throw error
  }

  throw new Error("The expand probe committed instead of rolling back")
}

// Drizzle wraps a driver failure and puts the SQL in `message`, so the trigger's own RAISE text
// survives one level down on `cause`.
function describeError(error: unknown): string {
  const messages: string[] = []

  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    messages.push(current.message)
  }

  return messages.join(" | ")
}

async function captureRejection(operation: Promise<unknown>): Promise<string> {
  try {
    await operation
  } catch (error) {
    return describeError(error)
  }

  throw new Error("Expected the statement to be rejected by the guard")
}
