import { sql } from "drizzle-orm"

import type postgres from "postgres"

import { afterEach, describe, expect, test } from "vitest"

import { readAuditSealerStatus, recordAuditSealerStatus, writeAuditEntry } from "@/lib/audit"

import { client, database } from "@/tests/integration/database"

import {
  computeChainHash,
  computeGenesisHash,
  computeRowsDigest,
  hashAuditRow
} from "../services/chain"
import { type AuditRowInput } from "../services/encoding"
import { runAuditSealingPass, sealableRowsQuery } from "../systemWrites"

type StoredSeal = {
  seal_no: string
  epoch: number
  horizon: string
  first_seq: string | null
  last_seq: string | null
  row_count: number
  rows_digest: string
  chain_hash: string
  genesis_nonce: string | null
  sealed_at_micros: string
  watermark: string
  caught_up: boolean
}

type StoredSealedRow = {
  seq: string
  seal_no: string
  encoding_version: number
  row_hash: string
}

const SYSTEM_ACTOR = {
  type: "system",
  name: "probe",
  onBehalfOfUserId: null,
  authMethod: "none"
} as const

async function writeEntries(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await writeAuditEntry(database, "settings.mcp.updated", {
      actor: SYSTEM_ACTOR,
      metadata: { enabled: index % 2 === 0 }
    })
  }
}

type OpenTransaction = {
  connection: postgres.ReservedSql
  writeEntries: (count: number) => Promise<void>
  commit: () => Promise<void>
}

const openConnections = new Set<postgres.ReservedSql>()

// A transaction on a connection of its own that holds its transaction id from the start and stays
// open until `commit`, so a test decides which of two transactions is older and which commits first.
// Its entries are inserted directly: the writer takes a Drizzle executor, which a reserved
// postgres.js connection cannot back.
async function openTransaction(): Promise<OpenTransaction> {
  const reserved = await client.reserve()

  openConnections.add(reserved)

  await reserved`BEGIN`
  await reserved`SELECT pg_current_xact_id()`

  return {
    connection: reserved,
    writeEntries: async (count) => {
      await reserved`
        INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
        SELECT 'settings.mcp.updated', 'system', 'probe', 'none', '{"enabled": true}'::jsonb
        FROM generate_series(1, ${count}::int)
      `
    },
    commit: async () => {
      await reserved`COMMIT`
      openConnections.delete(reserved)
      reserved.release()
    }
  }
}

// A failed test must not leave a transaction open: its id would hold the horizon back for every test
// after it.
afterEach(async () => {
  for (const reserved of openConnections) {
    await reserved`ROLLBACK`
    reserved.release()
  }

  openConnections.clear()
})

async function sealUntilCaughtUp(): Promise<number> {
  let sealedRows = 0

  for (;;) {
    const result = await runAuditSealingPass()

    if (result.status !== "sealed") throw new Error(`Unexpected pass result ${result.status}`)
    if (result.rows === 0) return sealedRows

    sealedRows += result.rows
  }
}

async function readSeals(): Promise<StoredSeal[]> {
  return [
    ...(await client<StoredSeal[]>`
      SELECT seal_no::text, epoch, horizon::text, first_seq::text, last_seq::text, row_count,
        rows_digest, chain_hash, genesis_nonce,
        (extract(epoch FROM sealed_at) * 1000000)::bigint::text AS sealed_at_micros,
        watermark::text, caught_up
      FROM audit_seals
      ORDER BY audit_seals.seal_no
    `)
  ]
}

async function readSealedRows(): Promise<StoredSealedRow[]> {
  return [
    ...(await client<StoredSealedRow[]>`
      SELECT seq::text, seal_no::text, encoding_version, row_hash
      FROM audit_sealed_rows
      ORDER BY audit_sealed_rows.seq
    `)
  ]
}

async function readAuditRowInputs(): Promise<Map<string, AuditRowInput>> {
  const rows = await client<
    {
      seq: string
      tx_id: string
      created_at_micros: string
      event: string
      actor_type: string
      actor_id: string | null
      on_behalf_of_type: string | null
      on_behalf_of_id: string | null
      session_id: string | null
      auth_method: string | null
      actor_roles: string[] | null
      entity_id: string | null
      correlation_id: string | null
      target_entity_type: string | null
      target_entity_id: string | null
      metadata_json: string | null
      ip_address: string | null
      user_agent: string | null
    }[]
  >`
    SELECT seq::text, tx_id::text,
      (extract(epoch FROM created_at) * 1000000)::bigint::text AS created_at_micros, event,
      actor_type::text, actor_id, on_behalf_of_type::text, on_behalf_of_id, session_id,
      auth_method, actor_roles, entity_id::text, correlation_id, target_entity_type,
      target_entity_id, metadata::text AS metadata_json, ip_address, user_agent
    FROM audit_logs
  `

  return new Map(
    rows.map((row) => [
      row.seq,
      {
        seq: row.seq,
        txId: row.tx_id,
        createdAtMicros: row.created_at_micros,
        event: row.event,
        actorType: row.actor_type,
        actorId: row.actor_id,
        onBehalfOfType: row.on_behalf_of_type,
        onBehalfOfId: row.on_behalf_of_id,
        sessionId: row.session_id,
        authMethod: row.auth_method,
        actorRoles: row.actor_roles,
        entityId: row.entity_id,
        correlationId: row.correlation_id,
        targetEntityType: row.target_entity_type,
        targetEntityId: row.target_entity_id,
        metadataJson: row.metadata_json,
        ipAddress: row.ip_address,
        userAgent: row.user_agent
      }
    ])
  )
}

// Recomputes every row hash, digest and chain hash from what the tables store, the way
// verification will, and returns the seals whose stored hashes disagree.
async function findChainMismatches(): Promise<string[]> {
  const [seals, sealedRows, auditRows] = await Promise.all([
    readSeals(),
    readSealedRows(),
    readAuditRowInputs()
  ])
  const mismatches: string[] = []

  let previous: Buffer | null = null

  for (const seal of seals) {
    const rowHashes = sealedRows
      .filter((row) => row.seal_no === seal.seal_no)
      .map((row) => {
        const input = auditRows.get(row.seq)

        if (!input) throw new Error(`Sealed row ${row.seq} has no audit row`)

        const rowHash = hashAuditRow(input, 1)

        if (rowHash.toString("hex") !== row.row_hash) mismatches.push(`row ${row.seq}`)

        return rowHash
      })
    const rowsDigest = computeRowsDigest(rowHashes)
    const chainHash = computeChainHash(
      previous ?? computeGenesisHash(Buffer.from(seal.genesis_nonce ?? "", "hex")),
      {
        sealNo: seal.seal_no,
        epoch: String(seal.epoch),
        horizon: seal.horizon,
        firstSeq: seal.first_seq,
        lastSeq: seal.last_seq,
        rowCount: String(seal.row_count),
        rowsDigest,
        sealedAtMicros: seal.sealed_at_micros
      }
    )

    if (rowsDigest.toString("hex") !== seal.rows_digest) mismatches.push(`digest ${seal.seal_no}`)
    if (chainHash.toString("hex") !== seal.chain_hash) mismatches.push(`chain ${seal.seal_no}`)

    previous = chainHash
  }

  return mismatches
}

// Drizzle wraps a driver failure and puts the SQL in `message`, so the database's own text sits one
// level down on `cause`.
async function captureRejection(operation: Promise<unknown>): Promise<string> {
  try {
    await operation
  } catch (error) {
    const messages: string[] = []

    for (let current: unknown = error; current instanceof Error; current = current.cause) {
      messages.push(current.message)
    }

    return messages.join(" | ")
  }

  throw new Error("Expected the statement to be refused")
}

describe("sealing the audit log", () => {
  test("seals the rows below the horizon in seq order, one seal per batch, on a chain that recomputes", async () => {
    await writeEntries(12)

    const result = await runAuditSealingPass({ batchSize: 5 })

    expect(result).toEqual({ status: "sealed", seals: 3, rows: 12, watermark: "12" })
    expect(
      (await readSeals()).map((seal) => ({
        sealNo: seal.seal_no,
        firstSeq: seal.first_seq,
        lastSeq: seal.last_seq,
        rowCount: seal.row_count,
        hasNonce: seal.genesis_nonce !== null,
        watermark: seal.watermark
      }))
    ).toEqual([
      { sealNo: "0", firstSeq: "1", lastSeq: "5", rowCount: 5, hasNonce: true, watermark: "5" },
      { sealNo: "1", firstSeq: "6", lastSeq: "10", rowCount: 5, hasNonce: false, watermark: "10" },
      { sealNo: "2", firstSeq: "11", lastSeq: "12", rowCount: 2, hasNonce: false, watermark: "12" }
    ])
    expect(await findChainMismatches()).toEqual([])
    expect(await readAuditSealerStatus()).toEqual({
      unsealedRows: 0,
      oldestUnsealedAt: null,
      stalled: false
    })
  })

  // The out-of-order commit: the older transaction takes the higher `seq`s and commits first, while
  // the younger one holds `seq` 1 open. The horizon is the younger one's id, so the older one's rows
  // are below it and sealed, and `seq` 1 waits for a later seal.
  test("seals a row whose transaction was still open in a later seal, below the seqs already sealed", async () => {
    const older = await openTransaction()
    const younger = await openTransaction()

    await younger.writeEntries(1)
    await older.writeEntries(3)
    await older.commit()

    const first = await runAuditSealingPass()

    await younger.commit()

    const second = await runAuditSealingPass()

    expect(first).toEqual({ status: "sealed", seals: 1, rows: 3, watermark: "0" })
    expect(second).toEqual({ status: "sealed", seals: 1, rows: 1, watermark: "4" })
    expect((await readSealedRows()).map((row) => ({ seq: row.seq, sealNo: row.seal_no }))).toEqual([
      { seq: "1", sealNo: "1" },
      { seq: "2", sealNo: "0" },
      { seq: "3", sealNo: "0" },
      { seq: "4", sealNo: "0" }
    ])
    expect(await findChainMismatches()).toEqual([])
  })

  // The horizon is the oldest open transaction's id, so rows committed by younger transactions wait
  // for it: the lag a long write transaction causes, and what the lag metric reports.
  test("counts the committed rows an older open transaction holds back as unsealed, with their age", async () => {
    const older = await openTransaction()

    try {
      await writeEntries(2)

      const result = await runAuditSealingPass()

      expect(result).toEqual({ status: "sealed", seals: 0, rows: 0, watermark: "0" })
      expect(await readAuditSealerStatus()).toEqual({
        unsealedRows: 2,
        oldestUnsealedAt: expect.any(Number),
        stalled: false
      })
    } finally {
      await older.commit()
    }
  })

  test("marks only the last seal of a pass that sealed every row below its horizon as caught up", async () => {
    await writeEntries(10)

    await runAuditSealingPass({ batchSize: 5 })
    await writeEntries(3)
    await runAuditSealingPass({ batchSize: 2, budgetMs: 0 })
    await runAuditSealingPass({ batchSize: 2 })

    expect(
      (await readSeals()).map((seal) => ({ lastSeq: seal.last_seq, caughtUp: seal.caught_up }))
    ).toEqual([
      { lastSeq: "5", caughtUp: false },
      { lastSeq: "10", caughtUp: true },
      { lastSeq: "12", caughtUp: false },
      { lastSeq: "13", caughtUp: true }
    ])
  })

  test("never seals a row twice when two passes run at once, and the key refuses a second record", async () => {
    await writeEntries(40)

    const results = await Promise.all([
      runAuditSealingPass({ batchSize: 7 }),
      runAuditSealingPass({ batchSize: 7 })
    ])
    const sealedRows = await readSealedRows()
    const duplicate = await captureRejection(
      client`
        INSERT INTO audit_sealed_rows (seq, seal_no, encoding_version, row_hash)
        VALUES (1, 99, 1, ${"0".repeat(64)})
      `
    )

    expect(
      results.reduce((total, result) => total + (result.status === "sealed" ? result.rows : 0), 0)
    ).toBe(40)
    expect(sealedRows.map((row) => row.seq)).toEqual(
      Array.from({ length: 40 }, (_, index) => String(index + 1))
    )
    expect(duplicate).toMatch(/audit_sealed_rows_pkey/)
  })

  test("stops with the stalled status when the horizon is below the current epoch's last seal", async () => {
    await writeEntries(2)
    await runAuditSealingPass()
    // A last seal whose horizon is far ahead of this cluster's transaction ids, as a database
    // moved to a fresh cluster would carry.
    await client`
      INSERT INTO audit_seals (seal_no, epoch, horizon, first_seq, last_seq, row_count, rows_digest,
        chain_hash, sealed_at, watermark, watermark_candidate_seq, watermark_candidate_xid)
      VALUES (1, 0, (pg_current_xact_id()::text::bigint + 1000000)::text::xid8, NULL, NULL, 0,
        ${"a".repeat(64)}, ${"b".repeat(64)}, now(), 2, 2, '1'::xid8)
    `
    await writeEntries(1)

    const result = await runAuditSealingPass()

    expect(result).toEqual({
      status: "stalled",
      reason: "horizon_behind_seal",
      seals: 0,
      rows: 0,
      watermark: "2"
    })
    expect((await readSealedRows()).map((row) => row.seq)).toEqual(["1", "2"])
    expect(await readAuditSealerStatus()).toMatchObject({ unsealedRows: 1, stalled: true })
  })

  test("seals up to a row the encoding refuses, stops there and reports it stalled", async () => {
    await writeEntries(2)
    await client`
      INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
      VALUES ('settings.mcp.updated', 'system', 'probe', 'none', '{"count": 1.0}'::jsonb)
    `
    await writeEntries(2)

    const first = await runAuditSealingPass()
    const second = await runAuditSealingPass()

    expect(first).toEqual({
      status: "stalled",
      reason: "unencodable_row",
      seals: 1,
      rows: 2,
      watermark: "2"
    })
    expect(second).toEqual({
      status: "stalled",
      reason: "unencodable_row",
      seals: 0,
      rows: 0,
      watermark: "2"
    })
    expect((await readSealedRows()).map((row) => row.seq)).toEqual(["1", "2"])
    expect((await readSeals()).map((seal) => seal.caught_up)).toEqual([false])
    expect(await readAuditSealerStatus()).toMatchObject({ unsealedRows: 3, stalled: true })
  })

  // A constraint trigger deferred to COMMIT fails the commit after every seal insert succeeded, the
  // last point at which the pass could still have recorded a status for seals that never landed.
  test("keeps the previous status when a pass's commit fails", async () => {
    const previous = { unsealedRows: 7, oldestUnsealedAt: null, stalled: true }

    await writeEntries(2)
    await recordAuditSealerStatus(previous)
    await client`
      CREATE FUNCTION audit_seals_refuse_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'commit refused by the test';
      END $$
    `
    await client`
      CREATE CONSTRAINT TRIGGER audit_seals_refuse_commit AFTER INSERT ON audit_seals
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION audit_seals_refuse_commit()
    `

    try {
      const failure = await captureRejection(runAuditSealingPass())

      expect(failure).toMatch(/commit refused by the test/)
      expect(await readSealedRows()).toEqual([])
      expect(await readAuditSealerStatus()).toEqual(previous)
    } finally {
      await client`DROP TRIGGER audit_seals_refuse_commit ON audit_seals`
      await client`DROP FUNCTION audit_seals_refuse_commit()`
    }
  })

  test("refuses UPDATE, DELETE and TRUNCATE on both seal tables", async () => {
    await writeEntries(1)
    await runAuditSealingPass()

    const refusals = [
      await captureRejection(client`UPDATE audit_seals SET epoch = 1`),
      await captureRejection(client`DELETE FROM audit_seals`),
      await captureRejection(client`TRUNCATE audit_seals`),
      await captureRejection(client`UPDATE audit_sealed_rows SET encoding_version = 2`),
      await captureRejection(client`DELETE FROM audit_sealed_rows`),
      await captureRejection(client`TRUNCATE audit_sealed_rows`)
    ]

    expect(refusals).toEqual([
      expect.stringMatching(/audit_seals is insert-only: UPDATE operations are not permitted/),
      expect.stringMatching(/audit_seals is insert-only: DELETE operations are not permitted/),
      expect.stringMatching(/audit_seals is insert-only: TRUNCATE operations are not permitted/),
      expect.stringMatching(
        /audit_sealed_rows is insert-only: UPDATE operations are not permitted/
      ),
      expect.stringMatching(
        /audit_sealed_rows is insert-only: DELETE operations are not permitted/
      ),
      expect.stringMatching(
        /audit_sealed_rows is insert-only: TRUNCATE operations are not permitted/
      )
    ])
  })
})

// The watermark is sound only if a transaction holds its id before it takes a `seq`
// (`0021_hold_audit_log_transaction_id.sql`). The row's values are computed while the row is built,
// the moment the identity takes its `seq`, so they show whether the id was already held then.
test("a transaction holds its id before its first row takes a seq", async () => {
  const [row] = await client.begin(async (transaction) => [
    ...(await transaction<{ held: boolean }[]>`
      INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
      VALUES ('settings.mcp.updated', 'system', 'probe', 'none',
        jsonb_build_object('held', pg_current_xact_id_if_assigned() IS NOT NULL))
      RETURNING (metadata ->> 'held')::boolean AS held
    `)
  ])

  expect(row).toEqual({ held: true })
})

// A45. `ANALYZE` runs first so the plan is the one a table with statistics gets: autovacuum
// analyzes a table this size in production, and a freshly loaded one without statistics leaves the
// planner guessing at the range's size.
test("on 100,000 sealed rows a pass with nothing new reads an index range above the watermark, and a late row below sealed ones is still found", async () => {
  const older = await openTransaction()
  const younger = await openTransaction()

  await younger.writeEntries(1)
  await older.connection`
      INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
      SELECT 'settings.mcp.updated', 'system', 'probe', 'none', jsonb_build_object('n', g)
      FROM generate_series(1, 100000) AS g
    `
  await older.commit()

  const sealedBeforeCommit = await sealUntilCaughtUp()

  await younger.commit()

  const sealedAfterCommit = await sealUntilCaughtUp()
  const [lastSeal] = (await readSeals()).slice(-1)

  await client`ANALYZE audit_logs`
  await client`ANALYZE audit_sealed_rows`

  const [snapshot] = await client<{ horizon: string }[]>`
      SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS horizon
    `
  const plan = await database.execute<{ "QUERY PLAN": string }>(
    sql`EXPLAIN ${sealableRowsQuery(lastSeal?.watermark ?? "0", {
      horizon: snapshot?.horizon ?? "0",
      batchSize: 5_000
    })}`
  )
  const planText = [...plan].map((line) => line["QUERY PLAN"]).join("\n")
  const lateRow = (await readSealedRows()).find((row) => row.seq === "1")

  expect(sealedBeforeCommit).toBe(100_000)
  expect(sealedAfterCommit).toBe(1)
  expect(lateRow?.seal_no).toBe(lastSeal?.seal_no)
  expect(lastSeal?.watermark).toBe("100001")
  expect(planText).toMatch(/Index (Only )?Scan using audit_logs_pkey on audit_logs/)
  expect(planText).toMatch(/Index Cond: \(seq > '?100001'?/)
  expect(planText).not.toMatch(/Seq Scan on audit_logs/)
  expect(planText).toMatch(/Index Only Scan using audit_sealed_rows_pkey on audit_sealed_rows/)
  expect(await runAuditSealingPass()).toEqual({
    status: "sealed",
    seals: 0,
    rows: 0,
    watermark: "100001"
  })
}, 180_000)
