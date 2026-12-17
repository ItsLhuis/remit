import { generateKeyPairSync, sign } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { writeAuditEntry } from "@/lib/audit"

import * as schema from "@/database/schema"

import { AUDIT_SEALER_LOCK_ID } from "@/features/auditChain/chainTransaction"
import { type CheckpointSigner, computeChainHash } from "@/features/auditChain/services"
import { runAuditSealingPass } from "@/features/auditChain/systemWrites"

import { client, database } from "@/tests/integration/database"

import { runAuditAdopt } from "../runAdopt"
import { runAuditVerify } from "../runVerify"

// The waits for the sealer's lock, about fifteen seconds each for the verification's checkpoint and
// for the adoption, end at once, so a test holding the lock stays within its timeout.
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: async () => undefined
}))

// How far below the old cluster's transaction ids the new cluster starts.
const CLUSTER_ID_DROP = 1_000_000n

type SealRow = {
  seal_no: string
  epoch: string
  horizon: string
  first_seq: string | null
  last_seq: string | null
  row_count: string
  rows_digest: string
  chain_hash: string
  sealed_at_micros: string
}

const signer = makeSigner()

let directory: string
let logPath: string

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "remit-audit-adopt-"))
  logPath = path.join(directory, "audit", "anchors.jsonl")
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function writeEntries(count: number): Promise<void> {
  for (let entry = 0; entry < count; entry += 1) {
    await writeAuditEntry(database, "settings.mcp.updated", {
      actor: { type: "system", name: "probe", onBehalfOfUserId: null, authMethod: "none" },
      metadata: { enabled: true }
    })
  }
}

// A database moved to a fresh cluster keeps its seals, whose horizons were taken where transaction
// ids ran higher than the new cluster's do, and its rows still unsealed at the move, which carry
// those higher ids. A test cannot lower the cluster's transaction ids, so it raises the stored ones
// instead, as the old cluster would have recorded them: the last seal's horizon and watermark
// candidate, with its chain hash recomputed so the moved chain still verifies, and the unsealed
// rows' `tx_id`. The guards refuse UPDATE, so it writes as the superuser in the replica role, which
// no product code may do. No checkpoint covers the seal yet, so none names the old chain hash.
async function simulateClusterMove(): Promise<void> {
  const [last, previous] = await client<SealRow[]>`
    SELECT seal_no::text, epoch::text, horizon::text, first_seq::text, last_seq::text,
      row_count::text, rows_digest, chain_hash,
      (extract(epoch FROM sealed_at) * 1000000)::bigint::text AS sealed_at_micros
    FROM audit_seals
    ORDER BY audit_seals.seal_no DESC
    LIMIT 2
  `

  if (!last || !previous) throw new Error("The move needs two seals")

  const horizon = (BigInt(last.horizon) + CLUSTER_ID_DROP).toString()
  const chainHash = computeChainHash(Buffer.from(previous.chain_hash, "hex"), {
    sealNo: last.seal_no,
    epoch: last.epoch,
    horizon,
    firstSeq: last.first_seq,
    lastSeq: last.last_seq,
    rowCount: last.row_count,
    rowsDigest: Buffer.from(last.rows_digest, "hex"),
    sealedAtMicros: last.sealed_at_micros
  }).toString("hex")

  await client.begin(async (transaction) => {
    await transaction`SET LOCAL session_replication_role = replica`
    await transaction`
      UPDATE audit_seals
      SET horizon = ${horizon}::xid8, chain_hash = ${chainHash},
        watermark_candidate_xid =
          (watermark_candidate_xid::text::numeric + ${CLUSTER_ID_DROP.toString()}::numeric)::text::xid8
      WHERE seal_no = ${last.seal_no}::bigint
    `
    await transaction`
      UPDATE audit_logs
      SET tx_id = (tx_id::text::numeric + ${CLUSTER_ID_DROP.toString()}::numeric)::text::xid8
      WHERE NOT EXISTS (SELECT 1 FROM audit_sealed_rows s WHERE s.seq = audit_logs.seq)
    `
  })
}

function adopt() {
  return runAuditAdopt({
    database,
    schema,
    anchorLogPath: logPath,
    encryptionKey: Buffer.alloc(32),
    currentAppVersion: "1.0.0",
    signer
  })
}

function verify() {
  return runAuditVerify({
    database,
    schema,
    options: { since: false, anchors: [], json: false },
    anchorLogPath: logPath,
    encryptionKey: Buffer.alloc(32),
    currentAppVersion: "1.0.0",
    loadSigner: async () => signer
  })
}

async function readSeals() {
  return client<{ seal_no: string; epoch: number; first_seq: string; last_seq: string }[]>`
    SELECT seal_no::text, epoch, first_seq::text, last_seq::text
    FROM audit_seals
    ORDER BY audit_seals.seal_no
  `
}

async function readAdoptedEntries() {
  return client<{ seq: string }[]>`
    SELECT seq::text FROM audit_logs WHERE event = 'audit.chain.adopted'
  `
}

test("adopt after a cluster move starts a new epoch, and the sealer and verification carry on", async () => {
  await writeEntries(2)
  await runAuditSealingPass()
  await writeEntries(2)
  await runAuditSealingPass()
  await writeEntries(2)
  await simulateClusterMove()
  await writeEntries(2)

  const stalled = await runAuditSealingPass()
  const report = await adopt()
  const [adopted] = await client<{ actor_type: string; actor_id: string; metadata: unknown }[]>`
    SELECT actor_type::text, actor_id, metadata FROM audit_logs WHERE event = 'audit.chain.adopted'
  `

  await writeEntries(1)

  const resumed = await runAuditSealingPass()
  const verified = await verify()

  expect(stalled).toMatchObject({ status: "stalled", reason: "horizon_behind_seal", seals: 0 })
  expect(report).toMatchObject({
    outcome: "adopted",
    exitCode: 0,
    verify: { outcome: "verified", checkpoint: { taken: true, checkpointNo: "0" } },
    adoption: { epoch: 1, sealNo: "2", seals: 1, rows: 6 },
    checkpoint: { taken: true, checkpointNo: "1" }
  })
  expect(adopted).toEqual({
    actor_type: "host_cli",
    actor_id: "remit:audit",
    metadata: { epoch: 1, sealNo: "2" }
  })
  expect(resumed).toMatchObject({ status: "sealed", seals: 1 })
  expect((await readSeals()).map((seal) => [seal.seal_no, seal.epoch])).toEqual([
    ["0", 0],
    ["1", 0],
    ["2", 1],
    ["3", 1]
  ])
  expect(verified).toMatchObject({ outcome: "verified", exitCode: 0, findings: [] })
})

test("adopt refuses a chain that does not verify and records no epoch", async () => {
  await writeEntries(2)
  await runAuditSealingPass()
  await writeEntries(2)
  await runAuditSealingPass()
  await simulateClusterMove()
  await client.begin(async (transaction) => {
    await transaction`SET LOCAL session_replication_role = replica`
    await transaction`UPDATE audit_logs SET event = 'settings.email.updated' WHERE seq = 1`
  })

  const report = await adopt()

  expect(report).toMatchObject({ outcome: "not_verified", exitCode: 1 })
  expect((await readSeals()).map((seal) => seal.epoch)).toEqual([0, 0])
})

test("adopt refuses when the database has not moved", async () => {
  await writeEntries(2)
  await runAuditSealingPass()

  const report = await adopt()

  expect(report).toMatchObject({ outcome: "not_moved", exitCode: 2 })
  expect((await readSeals()).map((seal) => seal.epoch)).toEqual([0])
})

test("adopt rolls back when a row the encoding refuses waits to be sealed", async () => {
  await writeEntries(2)
  await runAuditSealingPass()
  await writeEntries(2)
  await runAuditSealingPass()
  await simulateClusterMove()
  await writeEntries(2)
  await client`
    INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
    VALUES ('settings.mcp.updated', 'system', 'probe', 'none', '{"count": 1.0}'::jsonb)
  `

  const adoption = adopt()

  await expect(adoption).rejects.toThrow(/encoding refuses/)
  expect((await readSeals()).map((seal) => seal.epoch)).toEqual([0, 0])
  expect(await readAdoptedEntries()).toEqual([])
})

test("adopt refuses while another holder has the sealer's lock", async () => {
  await writeEntries(2)
  await runAuditSealingPass()
  await writeEntries(2)
  await runAuditSealingPass()
  await simulateClusterMove()

  const holder = await client.reserve()

  try {
    await holder`SELECT pg_advisory_lock(${AUDIT_SEALER_LOCK_ID}::bigint)`

    const report = await adopt()

    expect(report).toMatchObject({ outcome: "busy", exitCode: 2 })
    expect((await readSeals()).map((seal) => seal.epoch)).toEqual([0, 0])
    expect(await readAdoptedEntries()).toEqual([])
  } finally {
    await holder`SELECT pg_advisory_unlock(${AUDIT_SEALER_LOCK_ID}::bigint)`
    holder.release()
  }
})

function makeSigner(): CheckpointSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const { x } = publicKey.export({ format: "jwk" })

  return {
    publicKey: Buffer.from(x ?? "", "base64url"),
    sign: (message) => sign(null, message, privateKey)
  }
}
