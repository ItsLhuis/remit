import { generateKeyPairSync, sign } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { type TransactionSql } from "postgres"

import { afterEach, beforeEach, expect, test } from "vitest"

import { readAnchorLogText } from "@/lib/auditChain/anchorLog"

import { client } from "@/tests/integration/database"

import { takeDueAuditCheckpoint, takeForcedAuditCheckpoint } from "../checkpointWrites"
import { verifyAuditChain } from "../queries"
import { type CheckpointSigner } from "../services/checkpoint"
import { type VerifyFinding } from "../services/verify"
import { runAuditSealingPass } from "../systemWrites"

const signer = makeSigner()

let directory: string
let logPath: string

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "remit-verify-"))
  logPath = path.join(directory, "audit", "anchors.jsonl")
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function writeEntries(count: number): Promise<void> {
  await client`
    INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
    SELECT 'settings.mcp.updated', 'system', 'probe', 'none', '{"enabled": true}'::jsonb
    FROM generate_series(1, ${count}::int)
  `
}

async function seal(): Promise<void> {
  const result = await runAuditSealingPass()

  if (result.status !== "sealed") throw new Error(`Unexpected pass result ${result.status}`)
}

// Tampering as the test database's superuser: the replica role switches off the insert-only
// guards and the trigger that stamps `tx_id` and `created_at`, which no product code may do.
async function tamper(
  statements: (transaction: TransactionSql) => Promise<unknown>
): Promise<void> {
  await client.begin(async (transaction) => {
    await transaction`SET LOCAL session_replication_role = replica`
    await statements(transaction)
  })
}

async function verify(since = false) {
  return verifyAuditChain({
    since,
    loadAnchors: async () => [
      { kind: "log", name: logPath, text: await readAnchorLogText(logPath) }
    ]
  })
}

function codes(findings: readonly VerifyFinding[]) {
  return findings.map(({ code, seq, sealNo, checkpointNo, anchor, line }) => ({
    code,
    seq,
    sealNo,
    checkpointNo,
    anchor,
    line
  }))
}

test("a chain nobody touched verifies, and since starts after the newest anchored checkpoint", async () => {
  await writeEntries(3)
  await seal()
  await takeDueAuditCheckpoint(signer, { logPath })
  await writeEntries(2)
  await seal()

  const full = await verify()
  const since = await verify(true)

  expect(full).toMatchObject({
    outcome: "verified",
    findings: [],
    since: null,
    checked: { seals: 2, rows: 5, checkpoints: 1, anchorLines: 1 },
    head: { sealNo: "1", lastSeq: "5" }
  })
  expect(since).toMatchObject({
    outcome: "verified",
    findings: [],
    since: { sealNo: "0" },
    checked: { seals: 1, rows: 2 }
  })
})

test("a chain past seal 10, checkpoint 10 and seq 10 is numbered and checkpointed at its head and verifies", async () => {
  await writeEntries(9)
  await seal()
  await writeEntries(2)
  await seal()

  const checkpointNos: string[] = []

  for (let pass = 0; pass < 12; pass += 1) {
    await writeEntries(1)
    await seal()

    const taken = await takeForcedAuditCheckpoint(signer, { logPath })

    checkpointNos.push(taken.status === "taken" ? taken.checkpointNo : taken.status)
  }

  const [checkpoint] = await client<{ checkpoint_no: string; audit_seal_no: string }[]>`
    SELECT checkpoint_no::text, audit_seal_no::text
    FROM evidence_checkpoints
    ORDER BY evidence_checkpoints.checkpoint_no DESC
    LIMIT 1
  `
  const result = await verify()

  expect(checkpointNos).toEqual(Array.from({ length: 12 }, (_, index) => String(index)))
  expect(checkpoint).toEqual({ checkpoint_no: "11", audit_seal_no: "13" })
  expect(result).toMatchObject({ outcome: "verified", findings: [] })
})

test("an edited row is reported by its seq", async () => {
  await writeEntries(3)
  await seal()
  await tamper(
    (transaction) =>
      transaction`UPDATE audit_logs SET metadata = '{"enabled": false}'::jsonb WHERE seq = 2`
  )

  const result = await verify()

  expect(result.outcome).toBe("tampering")
  expect(codes(result.findings)).toEqual([
    { code: "row_edited", seq: "2", sealNo: "0", checkpointNo: null, anchor: null, line: null }
  ])
})

test("a deleted row is reported by its seq", async () => {
  await writeEntries(3)
  await seal()
  await tamper((transaction) => transaction`DELETE FROM audit_logs WHERE seq = 2`)

  const result = await verify()

  expect(result.outcome).toBe("tampering")
  expect(codes(result.findings)).toEqual([
    { code: "row_deleted", seq: "2", sealNo: "0", checkpointNo: null, anchor: null, line: null }
  ])
})

test("a deleted seal is reported missing, with the records it leaves behind", async () => {
  for (let pass = 0; pass < 3; pass += 1) {
    await writeEntries(2)
    await seal()
  }

  await tamper((transaction) => transaction`DELETE FROM audit_seals WHERE seal_no = 1`)

  const result = await verify()

  expect(result.outcome).toBe("tampering")
  expect(result.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "seal_missing", sealNo: "1", count: 1 }),
      expect.objectContaining({ code: "sealed_rows_orphaned", sealNo: "1", count: 2 })
    ])
  )
})

test("a tail truncated after an anchored checkpoint is reported against the anchor", async () => {
  await writeEntries(2)
  await seal()
  await writeEntries(2)
  await seal()
  await takeDueAuditCheckpoint(signer, { logPath })
  await tamper(async (transaction) => {
    await transaction`DELETE FROM audit_sealed_rows WHERE seal_no = 1`
    await transaction`DELETE FROM audit_seals WHERE seal_no = 1`
    await transaction`DELETE FROM audit_logs WHERE seq > 2`
  })

  const result = await verify()

  expect(result.outcome).toBe("tampering")
  expect(codes(result.findings)).toEqual(
    expect.arrayContaining([
      {
        code: "checkpoint_seal_absent",
        seq: null,
        sealNo: null,
        checkpointNo: null,
        anchor: logPath,
        line: 1
      }
    ])
  )
})

test("an older database put in place with no fork line is reported as rolled back", async () => {
  await writeEntries(2)
  await seal()
  await takeForcedAuditCheckpoint(signer, { logPath })
  await writeEntries(2)
  await seal()
  await takeForcedAuditCheckpoint(signer, { logPath })
  await tamper(async (transaction) => {
    await transaction`DELETE FROM evidence_checkpoints WHERE checkpoint_no = 1`
    await transaction`DELETE FROM audit_sealed_rows WHERE seal_no = 1`
    await transaction`DELETE FROM audit_seals WHERE seal_no = 1`
    await transaction`DELETE FROM audit_logs WHERE seq > 2`
  })

  const result = await verify()

  expect(result.outcome).toBe("tampering")
  expect(codes(result.findings)).toEqual([
    {
      code: "database_rolled_back",
      seq: null,
      sealNo: null,
      checkpointNo: null,
      anchor: logPath,
      line: 2
    }
  ])
})

test("a row sealed after a pass that had caught up below its horizon breaks completeness", async () => {
  await writeEntries(2)
  await seal()
  await tamper(
    (transaction) => transaction`
      INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, tx_id, created_at)
      SELECT 'settings.mcp.updated', 'system', 'probe', 'none', tx_id, now()
      FROM audit_logs WHERE seq = 1
    `
  )
  await seal()

  const result = await verify()

  expect(result.outcome).toBe("tampering")
  expect(codes(result.findings)).toEqual([
    { code: "row_late", seq: "3", sealNo: "1", checkpointNo: null, anchor: null, line: null }
  ])
})

test("rows sealed after a pass that stopped on a row it could not encode are not late once that row is fixed", async () => {
  await writeEntries(1)
  await client`
    INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
    VALUES ('settings.mcp.updated', 'system', 'probe', 'none', '{"count": 1.0}'::jsonb)
  `
  await writeEntries(1)
  await runAuditSealingPass()
  await tamper(
    (transaction) => transaction`UPDATE audit_logs SET metadata = '{"count": 1}' WHERE seq = 2`
  )
  await seal()

  const result = await verify()

  expect(result.outcome).toBe("verified")
  expect(result.findings).toEqual([])
})

test("rows a pass left behind on its time budget are not late, whatever the batch size was", async () => {
  await writeEntries(3)
  await runAuditSealingPass({ batchSize: 2, budgetMs: 0 })
  await seal()

  const result = await verify()

  expect(result.outcome).toBe("verified")
  expect(result.findings).toEqual([])
})

test("a row slipped in below the sealed watermark is reported, though no pass will seal it", async () => {
  await writeEntries(1)
  await client
    .begin(async (transaction) => {
      await transaction`
        INSERT INTO audit_logs (event, actor_type, actor_id, auth_method)
        VALUES ('settings.mcp.updated', 'system', 'probe', 'none')
      `
      throw new Error("roll back, leaving seq 2 unused")
    })
    .catch(() => undefined)
  await writeEntries(1)
  await seal()
  await tamper(
    (transaction) => transaction`
      INSERT INTO audit_logs (seq, event, actor_type, actor_id, auth_method, tx_id, created_at)
      OVERRIDING SYSTEM VALUE
      VALUES (2, 'settings.mcp.updated', 'system', 'probe', 'none', pg_current_xact_id(), now())
    `
  )
  await runAuditSealingPass()

  const result = await verify()

  expect(result.outcome).toBe("tampering")
  expect(codes(result.findings)).toEqual([
    {
      code: "row_unsealed_below_watermark",
      seq: "2",
      sealNo: null,
      checkpointNo: null,
      anchor: null,
      line: null
    }
  ])
})

test("a stalled sealer and a row it cannot encode are warnings, and the chain still verifies", async () => {
  await writeEntries(1)
  await seal()
  await tamper(
    (transaction) => transaction`
      INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, tx_id, created_at)
      VALUES ('settings.mcp.updated', 'system', 'probe', 'none', pg_current_xact_id(),
        now() - interval '10 minutes')
    `
  )
  await client`
    INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
    VALUES ('settings.mcp.updated', 'system', 'probe', 'none', '{"count": 1.0}'::jsonb)
  `

  const result = await verify()

  expect(result.outcome).toBe("verified")
  expect(result.findings).toEqual([
    expect.objectContaining({ code: "row_unencodable", severity: "warning", seq: "3" }),
    expect.objectContaining({ code: "sealer_stalled", severity: "warning", seq: "2", count: 2 })
  ])
})

function makeSigner(): CheckpointSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const { x } = publicKey.export({ format: "jwk" })

  return {
    publicKey: Buffer.from(x ?? "", "base64url"),
    sign: (message) => sign(null, message, privateKey)
  }
}
