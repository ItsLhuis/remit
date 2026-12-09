import { readdirSync } from "node:fs"
import { readFile } from "node:fs/promises"

import { eq } from "drizzle-orm"

import type postgres from "postgres"

import { describe, expect, test } from "vitest"

import { auditLogs, users } from "@/database/schema"

import { makeUser } from "@/tests/factories"
import { client, database } from "@/tests/integration/database"

import { writeAuditEntry } from "../index"

const MIGRATIONS = new URL("../../../drizzle/migrations/", import.meta.url)

// The suite's database is migrated before any row exists, so the copy is proven by replaying the
// migrations from the expand onwards over legacy rows, in a scratch schema of a transaction that is
// always rolled back. `0014` touches only `proposals`, and `0019` and `0020` only the seal tables, so
// they are left out.
const REPLAYED_MIGRATIONS = [
  "0013_boring_sabretooth.sql",
  "0015_reshape_audit_logs.sql",
  "0016_pink_lockjaw.sql",
  "0017_tough_sebastian_shaw.sql",
  "0018_stamp_audit_log_inserts.sql",
  "0021_hold_audit_log_transaction_id.sql"
]

const PROBE_SCHEMA = "audit_logs_contract_probe"

const REMOVED_KEYS = [
  "email",
  "filename",
  "filters.categories",
  "filters.search",
  "name",
  "respondentEmail",
  "signerEmail",
  "terminationReason"
]

const INSTANT = "2026-03-01T10:00:00.000Z"

// `auth.login.failed` and `client.created` share a timestamp and were inserted the other way round,
// so only `(created_at, id)` puts them in this order.
const HISTORY_ORDER = [
  "auth.login.failed",
  "client.created",
  "auth.password_reset.email_requested",
  "auth.password_reset.cli_issued",
  "instance.backup.completed",
  "instance.restore.completed",
  "auth.login.failed",
  "instance.restore.completed",
  "auth.login.failed",
  "instance.reset_data.completed",
  "team.member.invited",
  "team.invitation.canceled",
  "contract.signed",
  "contract.terminated",
  "proposal.otp.requested",
  "proposal.accepted",
  "proposal.rejected",
  "payment.stripe.checkout_started",
  "attachment.added",
  "attachment.removed",
  "expense.exported",
  "invoice.overdue",
  "api_token.created",
  "api_token.revoked",
  "mcp.tool.called",
  "audit.log.reshaped"
]

type ProbeRow = {
  seq: string
  event: string
  actor_type: string
  actor_id: string | null
  auth_method: string | null
  actor_roles: string[] | null
  metadata: Record<string, unknown> | null
  ip_address: string | null
  user_agent: string | null
  tx_id_is_copying_transaction: boolean
  created_at: string
}

type Catalog = {
  columns: string[]
  notNullColumns: string[]
  primaryKey: string[]
  indexes: string[]
  checks: string[]
  foreignKeys: string[]
  sequence: string | null
  triggers: string[]
}

type ProbeResult = {
  rows: ProbeRow[]
  nextSeq: string
  catalog: Catalog
  refusals: string[]
}

class RollbackProbe extends Error {
  constructor(readonly result: ProbeResult) {
    super("Rolled back the contract probe")
  }
}

describe("contracting audit_logs over legacy rows", () => {
  test("copies every row in history order under the copying transaction's id", async () => {
    const { rows, nextSeq } = await replayOverLegacyRows()

    expect(rows.map((row) => row.event)).toEqual(HISTORY_ORDER)
    expect(rows.map((row) => Number(row.seq))).toEqual(rows.map((_, index) => index + 1))
    expect(rows.filter((row) => !row.tx_id_is_copying_transaction)).toEqual([])
    expect(Number(nextSeq)).toBe(rows.length + 1)
  })

  test("keeps the created_at of every copied row", async () => {
    const { rows } = await replayOverLegacyRows()

    expect(rows.find((row) => row.event === "invoice.overdue")?.created_at).toBe(
      "2026-01-16T09:00:00Z"
    )
  })

  test("maps each legacy actor once and keeps the actor a row was written with", async () => {
    const { rows } = await replayOverLegacyRows()
    const actorOf = (event: string) => {
      const row = rows.find((candidate) => candidate.event === event)

      return row && actorFields(row)
    }

    expect({
      user: actorOf("client.created"),
      cli: actorOf("auth.password_reset.cli_issued"),
      worker: actorOf("instance.backup.completed"),
      anonymous: actorOf("auth.login.failed"),
      proposal: actorOf("proposal.accepted"),
      otpRequest: actorOf("proposal.otp.requested"),
      contract: actorOf("contract.signed"),
      checkout: actorOf("payment.stripe.checkout_started"),
      other: actorOf("invoice.overdue"),
      typed: actorOf("mcp.tool.called")
    }).toEqual({
      user: ["user", OWNER_ID, null, ["owner"]],
      cli: ["host_cli", "remit:reset-password", "host_shell", null],
      worker: ["system", "backup.run.sweep", "none", null],
      anonymous: ["anonymous", null, null, null],
      proposal: ["public_link", PROPOSAL_ID, "link_otp", null],
      otpRequest: ["public_link", PROPOSAL_ID, "link", null],
      contract: ["public_link", CONTRACT_ID, "link", null],
      checkout: ["public_link", INVOICE_ID, "link", null],
      other: ["system", "legacy", "none", null],
      typed: ["api_token", TOKEN_ID, "api_token", ["owner"]]
    })
  })

  // A request records no address when it sends no forwarding header to an instance without a proxy,
  // so the rows without one prove that the (user agent, event) pair, not the address, decides.
  test("names a host command only from a pair its command wrote with no address", async () => {
    const { rows } = await replayOverLegacyRows()
    const restoreAgentRows = rows
      .filter((row) => row.user_agent === "cli/restore")
      .map((row) => [row.event, row.ip_address, ...actorFields(row)])

    expect(restoreAgentRows).toEqual([
      ["instance.restore.completed", null, "host_cli", "remit:restore", "host_shell", null],
      ["auth.login.failed", "203.0.113.7", "anonymous", null, null, null],
      ["instance.restore.completed", "203.0.113.7", "system", "legacy", "none", null],
      ["auth.login.failed", null, "anonymous", null, null, null],
      ["instance.reset_data.completed", null, "system", "legacy", "none", null]
    ])
  })

  test("removes the keys that named a person or carried typed text, and keeps the rest", async () => {
    const { rows } = await replayOverLegacyRows()
    const metadataOf = (event: string) => rows.find((row) => row.event === event)?.metadata

    expect({
      failedSignIn: metadataOf("auth.login.failed"),
      resetRequest: metadataOf("auth.password_reset.email_requested"),
      cliReset: metadataOf("auth.password_reset.cli_issued"),
      invited: metadataOf("team.member.invited"),
      canceled: metadataOf("team.invitation.canceled"),
      signed: metadataOf("contract.signed"),
      terminated: metadataOf("contract.terminated"),
      accepted: metadataOf("proposal.accepted"),
      rejected: metadataOf("proposal.rejected"),
      attached: metadataOf("attachment.added"),
      removed: metadataOf("attachment.removed"),
      exported: metadataOf("expense.exported"),
      tokenCreated: metadataOf("api_token.created"),
      tokenRevoked: metadataOf("api_token.revoked"),
      untouched: metadataOf("client.created")
    }).toEqual({
      failedSignIn: { stage: "password" },
      resetRequest: {},
      cliReset: { previousMustChangePassword: false },
      invited: { role: "accountant" },
      canceled: { role: "accountant" },
      signed: { signatureId: "signature-1" },
      terminated: { previousStatus: "signed" },
      accepted: { action: "accept", otpId: "otp-1" },
      rejected: { action: "reject", otpId: "otp-2" },
      attached: { mimeType: "application/pdf" },
      removed: {},
      exported: { rowCount: 3, filters: { status: "draft" } },
      tokenCreated: { scopes: ["clients:read"], expiresAt: null },
      tokenRevoked: {},
      untouched: { email: "kept@example.com" }
    })
  })

  test("records the rewrite once, as the migration, with the rows it copied", async () => {
    const { rows } = await replayOverLegacyRows()
    const reshaped = rows.filter((row) => row.event === "audit.log.reshaped")

    expect(reshaped).toEqual([
      expect.objectContaining({
        actor_type: "system",
        actor_id: "migration:0015_reshape_audit_logs",
        metadata: { copiedRows: rows.length - 1, removedKeys: REMOVED_KEYS }
      })
    ])
  })

  test("still refuses UPDATE, DELETE and TRUNCATE on the rebuilt table", async () => {
    const { refusals } = await replayOverLegacyRows()

    expect(refusals).toEqual([
      expect.stringMatching(/audit_logs is insert-only: UPDATE operations are not permitted/),
      expect.stringMatching(/audit_logs is insert-only: DELETE operations are not permitted/),
      expect.stringMatching(/audit_logs is insert-only: TRUNCATE operations are not permitted/)
    ])
  })

  test("leaves the replayed table with the names, keys and triggers of the latest snapshot", async () => {
    const { catalog } = await replayOverLegacyRows()

    expect(catalog).toEqual(await readSnapshotCatalog())
  })
})

describe("the contracted audit_logs", () => {
  test("carries the names, keys and triggers of the latest snapshot", async () => {
    expect(await readCatalog(client, "public")).toEqual(await readSnapshotCatalog())
  })

  test("overwrites a tx_id and a created_at the writer supplied", async () => {
    const [row] = await client.begin(async (transaction) => {
      const inserted = await transaction<{ tx_id_is_current: boolean; created_now: boolean }[]>`
        INSERT INTO audit_logs (event, actor_type, actor_id, tx_id, created_at)
        VALUES ('probe.stamped', 'system', 'probe', '1'::xid8, '2000-01-01T00:00:00Z')
        RETURNING tx_id = pg_current_xact_id() AS tx_id_is_current, created_at = now() AS created_now
      `

      return [...inserted]
    })

    expect(row).toEqual({ tx_id_is_current: true, created_now: true })
  })

  test("lets a user an entry names be deleted, and keeps the entry", async () => {
    const user = await makeUser()

    await writeAuditEntry(database, "auth.password.changed", {
      actor: { type: "user", userId: user.id, sessionId: null, roles: null, authMethod: null }
    })

    await database.delete(users).where(eq(users.id, user.id))

    const entries = await database
      .select({ actorId: auditLogs.actorId })
      .from(auditLogs)
      .where(eq(auditLogs.event, "auth.password.changed"))

    expect(entries).toEqual([{ actorId: user.id }])
  })
})

const OWNER_ID = "00000000-0000-4000-8000-0000000000aa"
const PROPOSAL_ID = "00000000-0000-4000-8000-0000000000b1"
const CONTRACT_ID = "00000000-0000-4000-8000-0000000000b2"
const INVOICE_ID = "00000000-0000-4000-8000-0000000000b3"
const TOKEN_ID = "00000000-0000-4000-8000-0000000000b4"

// The table as `0000_initial_schema.sql` and `0001_insert_only_guards.sql` left it.
const LEGACY_TABLE = [
  `CREATE TABLE audit_logs (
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
  )`,
  `ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_actor_user_id_users_id_fk
    FOREIGN KEY (actor_user_id) REFERENCES public.users(id) ON DELETE SET NULL`,
  `CREATE INDEX audit_logs_event_created_at_idx ON audit_logs (event, created_at DESC NULLS LAST)`,
  `CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_user_id)`,
  `CREATE INDEX audit_logs_target_idx ON audit_logs (target_entity_type, target_entity_id)`,
  `CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION public.insert_only_guard()`,
  `CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION public.insert_only_guard()`,
  `CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION public.insert_only_guard()`
]

// Rows as the writers before the principal shape left them.
const LEGACY_ROWS = `
  INSERT INTO audit_logs
    (id, event, actor_user_id, actor_role, target_entity_type, target_entity_id, metadata,
     ip_address, user_agent, created_at)
  VALUES
    ('00000000-0000-4000-8000-000000000002', 'client.created', '${OWNER_ID}', 'owner', 'client',
     NULL, '{"email": "kept@example.com"}', NULL, NULL, '2026-01-01T09:00:00Z'),
    ('00000000-0000-4000-8000-000000000001', 'auth.login.failed', NULL, NULL, NULL, NULL,
     '{"email": "someone@example.com", "stage": "password"}', NULL, NULL, '2026-01-01T09:00:00Z'),
    (gen_random_uuid(), 'auth.password_reset.email_requested', NULL, NULL, NULL, NULL,
     '{"email": "someone@example.com"}', NULL, NULL, '2026-01-02T09:00:00Z'),
    (gen_random_uuid(), 'auth.password_reset.cli_issued', NULL, NULL, 'user', '${OWNER_ID}',
     '{"email": "o@example.com", "name": "Owner", "previousMustChangePassword": false}',
     NULL, 'cli/reset-password', '2026-01-03T09:00:00Z'),
    (gen_random_uuid(), 'instance.backup.completed', NULL, NULL, 'instance', NULL, '{}',
     NULL, 'worker/backup', '2026-01-04T09:00:00Z'),
    (gen_random_uuid(), 'instance.restore.completed', NULL, NULL, 'instance', NULL, '{}',
     NULL, 'cli/restore', '2026-01-04T10:00:00Z'),
    (gen_random_uuid(), 'auth.login.failed', NULL, NULL, NULL, NULL, '{"stage": "password"}',
     '203.0.113.7', 'cli/restore', '2026-01-04T11:00:00Z'),
    (gen_random_uuid(), 'instance.restore.completed', NULL, NULL, 'instance', NULL, '{}',
     '203.0.113.7', 'cli/restore', '2026-01-04T12:00:00Z'),
    (gen_random_uuid(), 'auth.login.failed', NULL, NULL, NULL, NULL, '{"stage": "password"}',
     NULL, 'cli/restore', '2026-01-04T13:00:00Z'),
    (gen_random_uuid(), 'instance.reset_data.completed', NULL, NULL, 'instance', NULL, '{}',
     NULL, 'cli/restore', '2026-01-04T14:00:00Z'),
    (gen_random_uuid(), 'team.member.invited', '${OWNER_ID}', 'owner', 'team_invitation', NULL,
     '{"email": "new@example.com", "role": "accountant"}', NULL, NULL, '2026-01-05T09:00:00Z'),
    (gen_random_uuid(), 'team.invitation.canceled', '${OWNER_ID}', 'owner', 'team_invitation', NULL,
     '{"email": "new@example.com", "role": "accountant"}', NULL, NULL, '2026-01-06T09:00:00Z'),
    (gen_random_uuid(), 'contract.signed', NULL, NULL, 'contract', '${CONTRACT_ID}',
     '{"signatureId": "signature-1", "signerEmail": "c@example.com"}', NULL, NULL,
     '2026-01-07T09:00:00Z'),
    (gen_random_uuid(), 'contract.terminated', '${OWNER_ID}', 'owner', 'contract', '${CONTRACT_ID}',
     '{"previousStatus": "signed", "terminationReason": "Typed by a person"}', NULL, NULL,
     '2026-01-08T09:00:00Z'),
    (gen_random_uuid(), 'proposal.otp.requested', NULL, NULL, 'proposal', '${PROPOSAL_ID}', '{}',
     NULL, NULL, '2026-01-09T09:00:00Z'),
    (gen_random_uuid(), 'proposal.accepted', NULL, NULL, 'proposal', '${PROPOSAL_ID}',
     '{"action": "accept", "otpId": "otp-1", "respondentEmail": "c@example.com"}', NULL, NULL,
     '2026-01-10T09:00:00Z'),
    (gen_random_uuid(), 'proposal.rejected', NULL, NULL, 'proposal', '${PROPOSAL_ID}',
     '{"action": "reject", "otpId": "otp-2", "respondentEmail": "c@example.com"}', NULL, NULL,
     '2026-01-11T09:00:00Z'),
    (gen_random_uuid(), 'payment.stripe.checkout_started', NULL, NULL, 'invoice', '${INVOICE_ID}',
     '{}', NULL, NULL, '2026-01-12T09:00:00Z'),
    (gen_random_uuid(), 'attachment.added', '${OWNER_ID}', 'owner', 'client', NULL,
     '{"filename": "passport.pdf", "mimeType": "application/pdf"}', NULL, NULL, '2026-01-13T09:00:00Z'),
    (gen_random_uuid(), 'attachment.removed', '${OWNER_ID}', 'owner', 'attachment', NULL,
     '{"filename": "passport.pdf"}', NULL, NULL, '2026-01-14T09:00:00Z'),
    (gen_random_uuid(), 'expense.exported', '${OWNER_ID}', 'owner', NULL, NULL,
     '{"rowCount": 3, "filters": {"search": "typed text", "categories": ["Travel"],
       "status": "draft"}}', NULL, NULL, '2026-01-15T09:00:00Z'),
    (gen_random_uuid(), 'invoice.overdue', NULL, NULL, 'invoice', '${INVOICE_ID}', '{}', NULL, NULL,
     '2026-01-16T09:00:00Z'),
    (gen_random_uuid(), 'api_token.created', '${OWNER_ID}', 'owner', 'api_token', '${TOKEN_ID}',
     '{"name": "Script", "scopes": ["clients:read"], "expiresAt": null}', NULL, NULL,
     '2026-01-17T09:00:00Z'),
    (gen_random_uuid(), 'api_token.revoked', '${OWNER_ID}', 'owner', 'api_token', '${TOKEN_ID}',
     '{"name": "Script"}', NULL, NULL, '2026-01-18T09:00:00Z')
`

// A row written between the expand and the contract, already carrying its principal. Every other
// probe row is written in the probe's own transaction, the one that also runs the copy, so this
// row's `tx_id` is the only one a copy that kept `tx_id` would leave behind. No trigger overwrites
// it yet: the stamping trigger comes after the copy.
const TYPED_ROW = `
  INSERT INTO audit_logs
    (event, actor_type, actor_id, on_behalf_of_type, on_behalf_of_id, auth_method, actor_roles,
     tx_id, created_at)
  VALUES
    ('mcp.tool.called', 'api_token', '${TOKEN_ID}', 'user', '${OWNER_ID}', 'api_token',
     ARRAY['owner'], '1'::xid8, '${INSTANT}')
`

async function replayOverLegacyRows(): Promise<ProbeResult> {
  await makeUser({ id: OWNER_ID })

  const migrations = await Promise.all(
    REPLAYED_MIGRATIONS.map(async (name) =>
      (await readFile(new URL(name, MIGRATIONS), "utf8"))
        .split("--> statement-breakpoint")
        .map((statement) => statement.replaceAll('"public".', `"${PROBE_SCHEMA}".`).trim())
        .filter(Boolean)
    )
  )
  const [expand = [], ...contract] = migrations

  return probeInRolledBackTransaction(async (transaction) => {
    await transaction.unsafe(`CREATE SCHEMA ${PROBE_SCHEMA}`)
    await transaction.unsafe(`SET LOCAL search_path TO ${PROBE_SCHEMA}, public`)

    for (const statement of LEGACY_TABLE) await transaction.unsafe(statement)

    await transaction.unsafe(LEGACY_ROWS)

    for (const statement of expand) await transaction.unsafe(statement)

    await transaction.unsafe(TYPED_ROW)

    for (const statement of contract.flat()) await transaction.unsafe(statement)

    const rows = await transaction.unsafe<ProbeRow[]>(`
      SELECT seq::text AS seq, metadata, event, actor_type::text AS actor_type, actor_id,
        auth_method, actor_roles, ip_address, user_agent,
        tx_id = pg_current_xact_id() AS tx_id_is_copying_transaction,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
      FROM audit_logs
      ORDER BY audit_logs.seq
    `)
    const [next] = await transaction.unsafe<{ seq: string }[]>(`
      INSERT INTO audit_logs (event, actor_type) VALUES ('probe.next', 'anonymous')
      RETURNING seq::text AS seq
    `)
    const refusals = [
      await captureRejection(transaction, "UPDATE audit_logs SET event = 'x'"),
      await captureRejection(transaction, "DELETE FROM audit_logs"),
      await captureRejection(transaction, "TRUNCATE audit_logs")
    ]

    return {
      rows: [...rows],
      nextSeq: next?.seq ?? "",
      catalog: await readCatalog(transaction, PROBE_SCHEMA),
      refusals
    }
  })
}

function actorFields(row: ProbeRow) {
  return [row.actor_type, row.actor_id, row.auth_method, row.actor_roles]
}

async function readCatalog(sql: postgres.Sql | postgres.TransactionSql, schema: string) {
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
async function readSnapshotCatalog(): Promise<Catalog> {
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

// The probe runs inside one transaction that is always rolled back, so the scratch schema and
// everything replayed into it never outlive the test.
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

  throw new Error("The contract probe committed instead of rolling back")
}

async function captureRejection(
  transaction: postgres.TransactionSql,
  statement: string
): Promise<string> {
  try {
    await transaction.savepoint((savepoint) => savepoint.unsafe(statement))
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }

  throw new Error(`Expected "${statement}" to be refused by the guard`)
}
