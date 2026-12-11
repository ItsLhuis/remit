import { sql } from "drizzle-orm"

import { anchorLogPath, appendAnchorLine } from "@/lib/auditChain/anchorLog"
import { env } from "@/lib/config/env"

import { database } from "@/database"
import { auditSigningKeys, evidenceCheckpoints } from "@/database/schema"

import {
  AUDIT_SEALER_LOCK_ID,
  readClockMicros,
  type SealTransaction,
  timestampFromMicros
} from "./chainTransaction"
import {
  type AnchorEntry,
  buildAnchorLine,
  type CheckpointSigner,
  computeGenesisHash,
  isCheckpointDue,
  signCheckpoint
} from "./services"

// Serializes appends to the anchor log across processes, apart from the sealer's lock so a slow
// fsync never holds up sealing. Every append reads the last line to link to it, and two appends that
// read the same one would both link to it.
const ANCHOR_LOG_LOCK_ID = "6973348332483266872"

type HeadSeal = {
  seal_no: string
  epoch: number
  last_seq: string | null
  chain_hash: string
}

type LastCheckpoint = {
  checkpoint_no: string
  seal_no: string
  row_count: string
  created_at_micros: string
}

type InsertedCheckpoint =
  { status: "busy" | "not_due" } | { status: "taken"; checkpointNo: string; entry: AnchorEntry }

export type AuditCheckpointResult =
  { status: "busy" | "not_due" } | { status: "taken"; checkpointNo: string; anchorLine: string }

type AuditCheckpointOptions = {
  logPath?: string
}

// Takes a checkpoint of the chain's head when one is due (`isCheckpointDue`), signed by `signer`,
// and anchors it. The insert commits first and the anchor line is appended after: a line outlives
// any rollback, so one written first could name a checkpoint the database never kept. A crash
// between the two leaves a checkpoint with no line, which the next anchored checkpoint covers, since
// its chain hash covers every earlier seal. The sealer's lock is held only for the insert, never
// across the file write.
export async function takeDueAuditCheckpoint(
  signer: CheckpointSigner,
  options: AuditCheckpointOptions = {}
): Promise<AuditCheckpointResult> {
  // READ COMMITTED, unlike the sealing pass: each statement after the lock sees every seal and
  // checkpoint committed before it, so the checkpoint number cannot collide with a newer one.
  const inserted = await database.transaction((transaction) =>
    insertDueCheckpoint(transaction, signer)
  )

  if (inserted.status !== "taken") return inserted

  const anchorLine = await appendAnchorEntry(
    inserted.entry,
    options.logPath ?? anchorLogPath(env.REMIT_DATA_DIR)
  )

  return { status: "taken", checkpointNo: inserted.checkpointNo, anchorLine }
}

async function insertDueCheckpoint(
  transaction: SealTransaction,
  signer: CheckpointSigner
): Promise<InsertedCheckpoint> {
  const [lock] = await transaction.execute<{ acquired: boolean }>(sql`
    SELECT pg_try_advisory_xact_lock(${AUDIT_SEALER_LOCK_ID}::bigint) AS acquired
  `)

  if (!lock?.acquired) return { status: "busy" }

  const [head] = await transaction.execute<HeadSeal>(sql`
    SELECT seal_no::text, epoch, last_seq::text, chain_hash
    FROM audit_seals
    ORDER BY seal_no DESC
    LIMIT 1
  `)

  if (!head) return { status: "not_due" }

  const [last] = await transaction.execute<LastCheckpoint>(sql`
    SELECT checkpoint_no::text, audit_seal_no::text AS seal_no, audit_row_count::text AS row_count,
      (extract(epoch FROM created_at) * 1000000)::bigint::text AS created_at_micros
    FROM evidence_checkpoints
    ORDER BY checkpoint_no DESC
    LIMIT 1
  `)
  // A range on the seal number's key: only the seals since the last checkpoint are summed.
  const [sinceLast] = await transaction.execute<{ rows: string }>(sql`
    SELECT coalesce(sum(row_count), 0)::text AS rows
    FROM audit_seals
    WHERE seal_no > ${last?.seal_no ?? "-1"}::bigint AND seal_no <= ${head.seal_no}::bigint
  `)
  const rowsSinceLast = sinceLast?.rows ?? "0"
  const createdAtMicros = await readClockMicros(transaction)

  const isDue = isCheckpointDue({
    lastCheckpoint: last ? { sealNo: last.seal_no, createdAtMicros: last.created_at_micros } : null,
    headSealNo: head.seal_no,
    rowsSinceLastCheckpoint: rowsSinceLast,
    nowMicros: createdAtMicros
  })

  if (!isDue) return { status: "not_due" }

  const checkpointNo = last ? String(BigInt(last.checkpoint_no) + 1n) : "0"
  const signed = signCheckpoint(
    {
      instance: await readInstance(transaction),
      audit: {
        epoch: String(head.epoch),
        seal_no: head.seal_no,
        last_seq: head.last_seq,
        chain_hash: head.chain_hash,
        row_count: String(BigInt(last?.row_count ?? "0") + BigInt(rowsSinceLast))
      },
      createdAtMicros
    },
    signer
  )
  const { audit } = signed.body.streams

  await transaction
    .insert(auditSigningKeys)
    .values({ keyId: signed.keyId, publicKey: signed.publicKey })
    .onConflictDoNothing()

  await transaction.insert(evidenceCheckpoints).values({
    checkpointNo: Number(checkpointNo),
    format: signed.body.format,
    instance: signed.body.instance,
    auditEpoch: Number(audit.epoch),
    auditSealNo: Number(audit.seal_no),
    auditLastSeq: audit.last_seq === null ? null : Number(audit.last_seq),
    auditChainHash: audit.chain_hash,
    auditRowCount: Number(audit.row_count),
    createdAt: timestampFromMicros(createdAtMicros),
    keyId: signed.keyId,
    signature: signed.signature
  })

  return { status: "taken", checkpointNo, entry: signed.entry }
}

// The instance is the chain's identity, the genesis hash of seal 0's nonce.
async function readInstance(transaction: SealTransaction): Promise<string> {
  const [genesis] = await transaction.execute<{ genesis_nonce: string | null }>(sql`
    SELECT genesis_nonce FROM audit_seals WHERE seal_no = 0
  `)

  if (!genesis?.genesis_nonce) throw new Error("The audit chain has no seal 0 to name it")

  return computeGenesisHash(Buffer.from(genesis.genesis_nonce, "hex")).toString("hex")
}

async function appendAnchorEntry(entry: AnchorEntry, logPath: string): Promise<string> {
  return database.transaction(async (transaction) => {
    await transaction.execute(sql`SELECT pg_advisory_xact_lock(${ANCHOR_LOG_LOCK_ID}::bigint)`)

    return appendAnchorLine(logPath, (previousLine) => buildAnchorLine(entry, previousLine))
  })
}
