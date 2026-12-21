import type postgres from "postgres"

import { expect, test } from "vitest"

import { client } from "@/tests/integration/database"

async function inRolledBackTransaction<T>(
  probe: (connection: postgres.ReservedSql) => Promise<T>
): Promise<T> {
  const reserved = await client.reserve()

  try {
    await reserved`BEGIN`

    return await probe(reserved)
  } finally {
    await reserved`ROLLBACK`
    reserved.release()
  }
}

// The watermark is sound only if a transaction holds its id before it takes a `seq`
// (`0021_hold_audit_log_transaction_id.sql`). The row's values are computed while the row is built,
// the moment the identity takes its `seq`, so they show whether the id was already held then.
async function insertHoldProbe(connection: postgres.ReservedSql): Promise<{ held: boolean }[]> {
  return [
    ...(await connection<{ held: boolean }[]>`
      INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
      VALUES ('settings.mcp.updated', 'system', 'probe', 'none',
        jsonb_build_object('held', pg_current_xact_id_if_assigned() IS NOT NULL))
      RETURNING (metadata ->> 'held')::boolean AS held
    `)
  ]
}

// The watermark also needs the identity to hand out one `seq` at a time. With a cache above 1 a
// session takes a block of values at once and the sequence's last value jumps to its end, so a later
// transaction of that session, younger than a pass that already read that last value, can still
// insert a `seq` at or below it (`features/auditChain/systemWrites.ts`).
async function readIdentityCache(connection: postgres.ReservedSql): Promise<number | undefined> {
  const [row] = await connection<{ cache: number }[]>`
    SELECT seqcache::int AS cache
    FROM pg_sequence
    WHERE seqrelid = pg_get_serial_sequence('audit_logs', 'seq')::regclass
  `

  return row?.cache
}

test("a transaction holds its id before its first row takes a seq", async () => {
  const rows = await inRolledBackTransaction(insertHoldProbe)

  expect(rows).toEqual([{ held: true }])
})

// Dropping the trigger is DDL, which would itself hand the probe's transaction an id, so the probe
// skips it with the replica role instead, which assigns none. The role also skips the row trigger
// `audit_logs_stamp_insert`, but that fires after the row is built and so after `held` is read.
test("a transaction that skips the statement trigger takes a seq before it holds an id", async () => {
  const rows = await inRolledBackTransaction(async (connection) => {
    await connection`SET LOCAL session_replication_role = replica`

    return insertHoldProbe(connection)
  })

  expect(rows).toEqual([{ held: false }])
})

test("the audit_logs identity hands out one seq at a time", async () => {
  expect(await inRolledBackTransaction(readIdentityCache)).toBe(1)
})

test("the identity cache check sees a cache above 1", async () => {
  const cache = await inRolledBackTransaction(async (connection) => {
    await connection`ALTER TABLE audit_logs ALTER COLUMN seq SET CACHE 2`

    return readIdentityCache(connection)
  })

  expect(cache).toBe(2)
})
