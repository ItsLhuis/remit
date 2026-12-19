import { generateKeyPairSync, sign } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { writeAuditEntry } from "@/lib/audit"

import { appendAnchorLine } from "@/lib/auditChain/anchorLog"

import { client, database } from "@/tests/integration/database"

import { AUDIT_SEALER_LOCK_ID } from "../chainTransaction"
import { ANCHOR_LOG_LOCK_ID, takeDueAuditCheckpoint } from "../checkpointWrites"
import { computeGenesisHash } from "../services/chain"
import {
  type CheckpointBody,
  type CheckpointSigner,
  checkAnchorLog,
  computeKeyId,
  hashAnchorLine,
  verifyCheckpointSignature
} from "../services/checkpoint"
import { runAuditSealingPass } from "../systemWrites"

// The real append, wrapped so one test can hold a checkpoint between its commit and its line.
vi.mock("@/lib/auditChain/anchorLog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auditChain/anchorLog")>()

  return { ...actual, appendAnchorLine: vi.fn(actual.appendAnchorLine) }
})

type StoredCheckpoint = {
  checkpoint_no: string
  format: string
  instance: string
  audit_epoch: number
  audit_seal_no: string
  audit_last_seq: string | null
  audit_chain_hash: string
  audit_row_count: string
  created_at_micros: string
  key_id: string
  signature: string
}

type StoredSigningKey = {
  key_id: string
  public_key: string
}

const signer = makeSigner()

let directory: string
let logPath: string

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "remit-anchors-"))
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

async function sealAll(): Promise<void> {
  const result = await runAuditSealingPass()

  if (result.status !== "sealed") throw new Error(`Unexpected pass result ${result.status}`)
}

async function readCheckpoints(): Promise<StoredCheckpoint[]> {
  return [
    ...(await client<StoredCheckpoint[]>`
      SELECT checkpoint_no::text, format, instance, audit_epoch, audit_seal_no::text,
        audit_last_seq::text, audit_chain_hash, audit_row_count::text,
        (extract(epoch FROM created_at) * 1000000)::bigint::text AS created_at_micros, key_id,
        signature
      FROM evidence_checkpoints
      ORDER BY evidence_checkpoints.checkpoint_no
    `)
  ]
}

async function readSigningKeys(): Promise<StoredSigningKey[]> {
  return [...(await client<StoredSigningKey[]>`SELECT key_id, public_key FROM audit_signing_keys`)]
}

async function readAnchorLines(): Promise<string[]> {
  return (await readFile(logPath, "utf8")).split("\n").slice(0, -1)
}

function toBody(checkpoint: StoredCheckpoint): CheckpointBody {
  return {
    format: "remit-checkpoint-v1",
    instance: checkpoint.instance,
    streams: {
      audit: {
        epoch: String(checkpoint.audit_epoch),
        seal_no: checkpoint.audit_seal_no,
        last_seq: checkpoint.audit_last_seq,
        chain_hash: checkpoint.audit_chain_hash,
        row_count: checkpoint.audit_row_count
      }
    },
    created_at: checkpoint.created_at_micros,
    key_id: checkpoint.key_id
  }
}

test("the first seal gets a checkpoint that verifies with the stored public key and is anchored", async () => {
  await writeAuditEntry(database, "settings.mcp.updated", {
    actor: { type: "system", name: "probe", onBehalfOfUserId: null, authMethod: "none" },
    metadata: { enabled: true }
  })
  await sealAll()

  const result = await takeDueAuditCheckpoint(signer, { logPath })
  const [checkpoint] = await readCheckpoints()
  const [key] = await readSigningKeys()
  const [seal] = await client<{ genesis_nonce: string; chain_hash: string }[]>`
    SELECT genesis_nonce, chain_hash FROM audit_seals WHERE seal_no = 0
  `
  const lines = await readAnchorLines()
  const body = checkpoint ? toBody(checkpoint) : null

  expect(result).toEqual({
    status: "taken",
    checkpointNo: "0",
    anchorLine: lines[0],
    entry: {
      kind: "checkpoint",
      body,
      public_key: key?.public_key,
      signature: checkpoint?.signature
    }
  })
  expect(key).toEqual({
    key_id: computeKeyId(signer.publicKey),
    public_key: signer.publicKey.toString("base64")
  })
  expect(checkpoint).toMatchObject({
    instance: computeGenesisHash(Buffer.from(seal?.genesis_nonce ?? "", "hex")).toString("hex"),
    audit_seal_no: "0",
    audit_last_seq: "1",
    audit_chain_hash: seal?.chain_hash,
    audit_row_count: "1",
    key_id: key?.key_id
  })
  expect(
    body && verifyCheckpointSignature(body, key?.public_key ?? "", checkpoint?.signature ?? "")
  ).toBe(true)
  expect(checkAnchorLog(lines)).toEqual({
    intact: true,
    lines: [
      {
        kind: "checkpoint",
        prev: null,
        body,
        public_key: key?.public_key,
        signature: checkpoint?.signature
      }
    ]
  })
})

test("the next checkpoint waits for 5,000 sealed rows, and its anchor line names the line before it", async () => {
  await writeEntries(1)
  await sealAll()
  await takeDueAuditCheckpoint(signer, { logPath })
  await writeEntries(4_999)
  await sealAll()

  const beforeThreshold = await takeDueAuditCheckpoint(signer, { logPath })
  const linesBeforeThreshold = await readAnchorLines()

  await writeEntries(1)
  await sealAll()

  const atThreshold = await takeDueAuditCheckpoint(signer, { logPath })
  const lines = await readAnchorLines()
  const checkpoints = await readCheckpoints()
  const keys = await readSigningKeys()

  expect(beforeThreshold).toEqual({ status: "not_due" })
  expect(linesBeforeThreshold).toHaveLength(1)
  expect(atThreshold).toMatchObject({ status: "taken", checkpointNo: "1" })
  expect(lines.slice(0, 1)).toEqual(linesBeforeThreshold)
  expect((JSON.parse(lines[1] ?? "{}") as { prev: string }).prev).toBe(
    hashAnchorLine(lines[0] ?? "")
  )
  expect(checkAnchorLog(lines).intact).toBe(true)
  expect(checkpoints.map((checkpoint) => checkpoint.audit_row_count)).toEqual(["1", "5001"])
  expect(
    checkpoints.every((checkpoint) =>
      verifyCheckpointSignature(toBody(checkpoint), keys[0]?.public_key ?? "", checkpoint.signature)
    )
  ).toBe(true)
  expect(keys).toHaveLength(1)
})

test("an idle chain and a chain with no seal take no checkpoint", async () => {
  const beforeAnySeal = await takeDueAuditCheckpoint(signer, { logPath })

  await writeEntries(1)
  await sealAll()
  await takeDueAuditCheckpoint(signer, { logPath })
  await sealAll()

  const idle = await takeDueAuditCheckpoint(signer, { logPath })

  expect(beforeAnySeal).toEqual({ status: "not_due" })
  expect(idle).toEqual({ status: "not_due" })
  expect(await readCheckpoints()).toHaveLength(1)
})

test("a checkpoint waits while another holder has the sealer's lock", async () => {
  await writeEntries(1)
  await sealAll()

  const holder = await client.reserve()

  try {
    await holder`SELECT pg_advisory_lock(${AUDIT_SEALER_LOCK_ID}::bigint)`

    const result = await takeDueAuditCheckpoint(signer, { logPath })

    expect(result).toEqual({ status: "busy" })
    expect(await readCheckpoints()).toEqual([])
  } finally {
    await holder`SELECT pg_advisory_unlock(${AUDIT_SEALER_LOCK_ID}::bigint)`
    holder.release()
  }
})

// The anchor line is appended only after the checkpoint commits, so a log that cannot be written
// leaves a stored checkpoint with no line, never a line naming a checkpoint the database lost.
test("a checkpoint stays stored when its anchor line cannot be written", async () => {
  await writeEntries(1)
  await sealAll()
  await writeFile(path.join(directory, "audit"), "a file where the directory should be")

  await expect(takeDueAuditCheckpoint(signer, { logPath })).rejects.toThrow()
  expect(await readCheckpoints()).toHaveLength(1)
})

// The session holding the anchor lock ends once the line is synced, so the unlock has no connection
// left to run on; the checkpoint is stored and anchored all the same.
test("a checkpoint whose line is synced is taken even when the anchor lock's connection is gone", async () => {
  const { appendAnchorLine: append } = await vi.importActual<
    typeof import("@/lib/auditChain/anchorLog")
  >("@/lib/auditChain/anchorLog")

  vi.mocked(appendAnchorLine).mockImplementationOnce(async (...args) => {
    const line = await append(...args)

    await client`
      SELECT pg_terminate_backend(pid)
      FROM pg_locks
      WHERE locktype = 'advisory' AND granted AND objsubid = 1
        AND ((classid::int8 << 32) | objid::int8) = ${ANCHOR_LOG_LOCK_ID}::bigint
    `

    return line
  })
  await writeEntries(1)
  await sealAll()

  const result = await takeDueAuditCheckpoint(signer, { logPath })

  expect(result).toMatchObject({ status: "taken", checkpointNo: "0" })
  expect(await readCheckpoints()).toHaveLength(1)
  expect(await readAnchorLines()).toHaveLength(1)
})

// The first taker is held between its commit and its line. A second taker that could commit the
// next checkpoint then might also append first, so it must wait instead.
test("a second taker waits for the first one's anchor line, so lines follow checkpoint_no", async () => {
  const { appendAnchorLine: append } = await vi.importActual<
    typeof import("@/lib/auditChain/anchorLog")
  >("@/lib/auditChain/anchorLog")
  const appendHeld = Promise.withResolvers<void>()
  const appendReleased = Promise.withResolvers<void>()

  vi.mocked(appendAnchorLine).mockImplementationOnce(async (...args) => {
    appendHeld.resolve()
    await appendReleased.promise

    return append(...args)
  })
  await writeEntries(1)
  await sealAll()

  const first = takeDueAuditCheckpoint(signer, { logPath })

  await appendHeld.promise
  await writeEntries(5_000)
  await sealAll()

  const second = takeDueAuditCheckpoint(signer, { logPath })

  await vi.waitFor(async () => expect(await countAdvisoryLockWaiters()).toBe(1))

  const storedWhileLinePending = await readCheckpoints()

  appendReleased.resolve()

  const results = await Promise.all([first, second])
  const lines = await readAnchorLines()
  const checkpoints = await readCheckpoints()

  expect(storedWhileLinePending).toHaveLength(1)
  expect(results).toMatchObject([
    { status: "taken", checkpointNo: "0" },
    { status: "taken", checkpointNo: "1" }
  ])
  expect(lines.map((line) => (JSON.parse(line) as { body: CheckpointBody }).body)).toEqual(
    checkpoints.map(toBody)
  )
})

async function countAdvisoryLockWaiters(): Promise<number> {
  const [row] = await client<{ waiting: number }[]>`
    SELECT count(*)::int AS waiting
    FROM pg_stat_activity
    WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
  `

  return row?.waiting ?? 0
}

// A key of the test's own: the loader in `lib/auditChain/signingKey.ts` is fenced to the signing
// paths, and the pass needs only something that signs.
function makeSigner(): CheckpointSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")

  return {
    publicKey: Buffer.from(publicKey.export({ format: "jwk" }).x ?? "", "base64url"),
    sign: (message) => sign(null, message, privateKey)
  }
}

test("checkpoints and signing keys refuse UPDATE, DELETE and TRUNCATE", async () => {
  await writeEntries(1)
  await sealAll()
  await takeDueAuditCheckpoint(signer, { logPath })

  const refusals = [
    await captureRejection(client`UPDATE evidence_checkpoints SET audit_row_count = 0`),
    await captureRejection(client`DELETE FROM evidence_checkpoints`),
    await captureRejection(client`TRUNCATE evidence_checkpoints`),
    await captureRejection(client`UPDATE audit_signing_keys SET created_at = now()`),
    await captureRejection(client`DELETE FROM audit_signing_keys`),
    await captureRejection(client`TRUNCATE audit_signing_keys`)
  ]

  expect(refusals).toEqual(
    ["evidence_checkpoints", "audit_signing_keys"].flatMap((table) =>
      ["UPDATE", "DELETE", "TRUNCATE"].map((operation) =>
        expect.stringMatching(
          new RegExp(`${table} is insert-only: ${operation} operations are not permitted`)
        )
      )
    )
  )
  expect(await readCheckpoints()).toHaveLength(1)
  expect(await readSigningKeys()).toHaveLength(1)
})

async function captureRejection(operation: Promise<unknown>): Promise<string> {
  try {
    await operation
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }

  return "resolved"
}
