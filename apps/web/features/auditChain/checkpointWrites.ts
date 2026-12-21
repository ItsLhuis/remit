import { setTimeout as sleep } from "node:timers/promises"

import { sql } from "drizzle-orm"

import { type AuditActor, buildAuditRow } from "@/lib/audit"
import { insertAuditRowWithPostgres } from "@/lib/audit/postgresInsert"

import { logger } from "@/lib/logger"

import { anchorLogPath, appendAnchorLine } from "@/lib/auditChain/anchorLog"
import { env } from "@/lib/config/env"

import { client, onReservedConnection } from "@/database"

import { AUDIT_SEALER_LOCK_ID, readClockMicros, timestampFromMicros } from "./chainTransaction"
import {
  type AnchorEntry,
  buildAnchorLine,
  type CheckpointEntry,
  type CheckpointSigner,
  computeGenesisHash,
  computeKeyId,
  type ForkContent,
  isCheckpointDue,
  signCheckpoint,
  signFork,
  signKeyReset
} from "./services"

// Serializes checkpoint writers across processes, from before a checkpoint's number is chosen until
// its line is on disk, apart from the sealer's lock so a slow fsync never holds up sealing. Every
// append reads the last line to link to it, and two appends that read the same one would both link
// to it.
export const ANCHOR_LOG_LOCK_ID = "6973348332483266872"

// A sealing pass holds the sealer's lock for at most about four seconds (`PASS_BUDGET_MS` in
// `systemWrites.ts`), so a forced checkpoint retries for longer than one pass before it reports
// the chain busy, which only a restore holding the lock keeps it.
const FORCED_LOCK_ATTEMPTS = 30

const FORCED_LOCK_RETRY_MS = 500

const INSTANCE_TARGET = { type: "instance", id: null }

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
  { status: "busy" | "not_due" } | { status: "taken"; checkpointNo: string; entry: CheckpointEntry }

// A taken checkpoint carries its signed entry, which a backup archive's manifest records
// (`scripts/core/backup/executeBackup.ts`).
export type AuditCheckpointResult =
  | { status: "busy" | "not_due" }
  | {
      status: "taken"
      checkpointNo: string
      anchorLine: string
      entry: CheckpointEntry
    }

type AuditCheckpointOptions = {
  logPath?: string
}

// The command that changes the signing key, recorded as the actor of the change.
export type KeyChangeActor = Extract<AuditActor, { type: "host_cli" }>

// What a key rotation adds to a forced checkpoint: the new key, which the checkpoint names and
// which is stored beside the signer's, and who rotated it.
type Endorsement = {
  publicKey: Buffer
  actor: KeyChangeActor
}

// `due` on the sealer's schedule (`isCheckpointDue`); `forced` whenever a seal exists, as
// verify, backup, restore and key rotation take one (proposal section 8).
type CheckpointMode = "due" | "forced"

type ReservedConnection = Awaited<ReturnType<typeof client.reserve>>

type CheckpointTransaction = ReturnType<typeof onReservedConnection>

// Takes a checkpoint of the chain's head when one is due (`isCheckpointDue`), signed by `signer`,
// and anchors it. The insert commits first and the anchor line is appended after: a line outlives
// any rollback, so one written first could name a checkpoint the database never kept. A crash
// between the two leaves a checkpoint with no line, which the next anchored checkpoint covers, since
// its chain hash covers every earlier seal.
//
// Lines land in `checkpoint_no` order. The anchor lock is a session lock, taken before the
// transaction that numbers the checkpoint and released only once its line is synced, so a writer
// that numbers the next checkpoint does so after this one's line is on disk, and appends after it.
// The transaction runs on the connection holding the lock, so a writer waiting for it never needs a
// second pooled connection that waiters could exhaust. The sealer's lock is taken inside, by try,
// and held only for the insert, never across the file write.
//
// The ordering holds only while that connection lives. If it drops after COMMIT and before the line
// is synced, Postgres ends the session and releases the anchor lock with it, so another writer can
// number and append the next checkpoint first, and this line then links after that one's. The
// limit is recorded in `openspec/specs/audit-sealing/spec.md` ("Known limits").
export async function takeDueAuditCheckpoint(
  signer: CheckpointSigner,
  options: AuditCheckpointOptions = {}
): Promise<AuditCheckpointResult> {
  return takeAuditCheckpoint(signer, "due", options, null)
}

// A checkpoint of the chain's head whether or not one is due, anchored as `takeDueAuditCheckpoint`
// anchors one. It returns `not_due` only when no seal exists yet.
export async function takeForcedAuditCheckpoint(
  signer: CheckpointSigner,
  options: AuditCheckpointOptions = {}
): Promise<AuditCheckpointResult> {
  return takeAuditCheckpoint(signer, "forced", options, null)
}

// The checkpoint `remit:audit rotate-key` takes: forced, signed by the current key and naming the
// key that signs after it (`endorses` in `services/checkpoint.ts`). The new public key and the
// `audit.signing_key.rotated` entry commit with it, so an endorsement is never stored without its
// key or its record.
export async function takeEndorsingAuditCheckpoint(
  signer: CheckpointSigner,
  endorsement: Endorsement,
  options: AuditCheckpointOptions = {}
): Promise<AuditCheckpointResult> {
  return takeAuditCheckpoint(signer, "forced", options, endorsement)
}

// The `key_reset` line `remit:audit rotate-key --lost` appends, signed by the new key, after
// the new public key and the `audit.signing_key.reset` entry commit. It takes no sealer lock of
// its own: its caller holds one (`holdAuditChain`) so that no restore runs meanwhile, and the anchor
// lock alone orders its line among the checkpoints'.
export async function anchorAuditKeyReset(
  signer: CheckpointSigner,
  actor: KeyChangeActor,
  options: AuditCheckpointOptions = {}
): Promise<{ anchorLine: string }> {
  const logPath = options.logPath ?? anchorLogPath(env.REMIT_AUDIT_DIR)

  return holdAnchorLock(async (connection) => {
    const entry = await inTransaction(connection, () => insertKeyReset(connection, signer, actor))
    const anchorLine = await appendAnchorLine(logPath, (previousLine) =>
      buildAnchorLine(entry, previousLine)
    )

    return { anchorLine }
  })
}

// What `remit:restore` names in its `fork` line beyond the chain and the time, which this reads.
export type AuditForkContent = Omit<ForkContent, "instance" | "createdAtMicros">

// The `fork` line `remit:restore` appends once the restored database is sealed into its own epoch,
// signed by the instance's key. The key is stored too, so a database restored from before a
// rotation holds the key that signs from now on. Like `anchorAuditKeyReset`, it takes no sealer
// lock of its own, which the restore itself holds (`holdAuditChain` in `restoreHold.ts`): no checkpoint can
// be taken meanwhile, so the newest checkpoint the restore read from the log is still the newest.
export async function anchorAuditFork(
  signer: CheckpointSigner,
  fork: AuditForkContent,
  options: AuditCheckpointOptions = {}
): Promise<{ anchorLine: string }> {
  const logPath = options.logPath ?? anchorLogPath(env.REMIT_AUDIT_DIR)

  return holdAnchorLock(async (connection) => {
    const entry = await inTransaction(connection, () => insertFork(connection, signer, fork))
    const anchorLine = await appendAnchorLine(logPath, (previousLine) =>
      buildAnchorLine(entry, previousLine)
    )

    return { anchorLine }
  })
}

async function takeAuditCheckpoint(
  signer: CheckpointSigner,
  mode: CheckpointMode,
  options: AuditCheckpointOptions,
  endorsement: Endorsement | null
): Promise<AuditCheckpointResult> {
  const logPath = options.logPath ?? anchorLogPath(env.REMIT_AUDIT_DIR)

  return holdAnchorLock(async (connection) => {
    const inserted = await inTransaction(connection, () =>
      insertDueCheckpoint(connection, signer, mode, endorsement)
    )

    if (inserted.status !== "taken") return inserted

    const anchorLine = await appendAnchorLine(logPath, (previousLine) =>
      buildAnchorLine(inserted.entry, previousLine)
    )

    return {
      status: "taken",
      checkpointNo: inserted.checkpointNo,
      anchorLine,
      entry: inserted.entry
    }
  })
}

// The anchor lock is held on a reserved connection until `work` has synced its line, as
// `takeDueAuditCheckpoint` describes.
async function holdAnchorLock<Result>(
  work: (connection: ReservedConnection) => Promise<Result>
): Promise<Result> {
  const connection = await client.reserve()

  try {
    await connection`SELECT pg_advisory_lock(${ANCHOR_LOG_LOCK_ID}::bigint)`

    try {
      return await work(connection)
    } finally {
      await releaseAnchorLock(connection)
    }
  } finally {
    connection.release()
  }
}

// An unlock fails when the connection is gone, and Postgres released the session lock with it. The
// checkpoint's outcome, a stored checkpoint with its line synced or the append's own error, is what
// the job reports, so the unlock's failure is logged and never replaces it.
async function releaseAnchorLock(connection: ReservedConnection): Promise<void> {
  try {
    await connection`SELECT pg_advisory_unlock(${ANCHOR_LOG_LOCK_ID}::bigint)`
  } catch (error) {
    logger.error(
      { action: "audit.checkpoint.unlock", err: error },
      "Releasing the anchor log lock failed"
    )
  }
}

// Opened by hand: postgres.js runs `begin` on a pooled connection of its own choosing, and this
// transaction must run on the one holding the anchor lock. READ COMMITTED, unlike the sealing pass:
// each statement after the sealer's lock sees every seal and checkpoint committed before it, so the
// checkpoint number cannot collide with a newer one.
async function inTransaction<Result>(
  connection: ReservedConnection,
  work: () => Promise<Result>
): Promise<Result> {
  await connection`BEGIN`

  let result: Result

  try {
    result = await work()
  } catch (error) {
    // A failed rollback means the connection is gone, and its session's end rolls the transaction
    // back; the insert's own error is the one worth reporting.
    await connection`ROLLBACK`.catch(() => undefined)

    throw error
  }

  await connection`COMMIT`

  return result
}

async function insertDueCheckpoint(
  connection: ReservedConnection,
  signer: CheckpointSigner,
  mode: CheckpointMode,
  endorsement: Endorsement | null
): Promise<InsertedCheckpoint> {
  const transaction = onReservedConnection(connection)

  if (!(await acquireSealerLock(transaction, mode))) return { status: "busy" }

  // Both orderings name the table: a bare name would be the `::text` output column, which sorts 9
  // after 10.
  const [head] = await transaction.execute<HeadSeal>(sql`
    SELECT seal_no::text, epoch, last_seq::text, chain_hash
    FROM audit_seals
    ORDER BY audit_seals.seal_no DESC
    LIMIT 1
  `)

  if (!head) return { status: "not_due" }

  const [last] = await transaction.execute<LastCheckpoint>(sql`
    SELECT checkpoint_no::text, audit_seal_no::text AS seal_no, audit_row_count::text AS row_count,
      (extract(epoch FROM created_at) * 1000000)::bigint::text AS created_at_micros
    FROM evidence_checkpoints
    ORDER BY evidence_checkpoints.checkpoint_no DESC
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

  const isDue =
    mode === "forced" ||
    isCheckpointDue({
      lastCheckpoint: last
        ? { sealNo: last.seal_no, createdAtMicros: last.created_at_micros }
        : null,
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
      createdAtMicros,
      ...(endorsement ? { endorsesKeyId: computeKeyId(endorsement.publicKey) } : {})
    },
    signer
  )
  const { audit } = signed.body.streams

  await insertSigningKey(transaction, signer.publicKey)

  await transaction.execute(sql`
    INSERT INTO evidence_checkpoints (checkpoint_no, format, instance, audit_epoch, audit_seal_no,
      audit_last_seq, audit_chain_hash, audit_row_count, created_at, key_id, endorses_key_id,
      signature)
    VALUES (${checkpointNo}::bigint, ${signed.body.format}, ${signed.body.instance},
      ${audit.epoch}::integer, ${audit.seal_no}::bigint, ${audit.last_seq}::bigint,
      ${audit.chain_hash}, ${audit.row_count}::bigint, ${timestampFromMicros(createdAtMicros)},
      ${signed.keyId}, ${signed.body.endorses ?? null}, ${signed.signature})
  `)

  if (endorsement) {
    await insertSigningKey(transaction, endorsement.publicKey)
    await insertAuditRowWithPostgres(
      connection,
      buildAuditRow("audit.signing_key.rotated", {
        actor: endorsement.actor,
        target: INSTANCE_TARGET,
        metadata: {
          keyId: computeKeyId(endorsement.publicKey),
          previousKeyId: signed.keyId,
          checkpointNo
        }
      })
    )
  }

  return { status: "taken", checkpointNo, entry: signed.entry }
}

async function insertKeyReset(
  connection: ReservedConnection,
  signer: CheckpointSigner,
  actor: KeyChangeActor
): Promise<AnchorEntry> {
  const transaction = onReservedConnection(connection)
  const entry = signKeyReset(
    {
      instance: await readInstanceOrNull(transaction),
      createdAtMicros: await readClockMicros(transaction)
    },
    signer
  )

  await insertSigningKey(transaction, signer.publicKey)
  await insertAuditRowWithPostgres(
    connection,
    buildAuditRow("audit.signing_key.reset", {
      actor,
      target: INSTANCE_TARGET,
      metadata: { keyId: computeKeyId(signer.publicKey) }
    })
  )

  return entry
}

async function insertFork(
  connection: ReservedConnection,
  signer: CheckpointSigner,
  fork: AuditForkContent
): Promise<AnchorEntry> {
  const transaction = onReservedConnection(connection)
  const entry = signFork(
    {
      ...fork,
      instance: await readInstanceOrNull(transaction),
      createdAtMicros: await readClockMicros(transaction)
    },
    signer
  )

  await insertSigningKey(transaction, signer.publicKey)

  return entry
}

async function insertSigningKey(
  transaction: CheckpointTransaction,
  publicKey: Buffer
): Promise<void> {
  await transaction.execute(sql`
    INSERT INTO audit_signing_keys (key_id, public_key)
    VALUES (${computeKeyId(publicKey)}, ${publicKey.toString("base64")})
    ON CONFLICT DO NOTHING
  `)
}

// Each try runs in the READ COMMITTED transaction, so the reads after it see the seals the pass
// that held the lock committed.
async function acquireSealerLock(
  transaction: CheckpointTransaction,
  mode: CheckpointMode
): Promise<boolean> {
  const attempts = mode === "forced" ? FORCED_LOCK_ATTEMPTS : 1

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const [lock] = await transaction.execute<{ acquired: boolean }>(sql`
      SELECT pg_try_advisory_xact_lock(${AUDIT_SEALER_LOCK_ID}::bigint) AS acquired
    `)

    if (lock?.acquired) return true
    if (attempt < attempts) await sleep(FORCED_LOCK_RETRY_MS)
  }

  return false
}

// The instance is the chain's identity, the genesis hash of seal 0's nonce.
async function readInstance(transaction: CheckpointTransaction): Promise<string> {
  const instance = await readInstanceOrNull(transaction)

  if (!instance) throw new Error("The audit chain has no seal 0 to name it")

  return instance
}

async function readInstanceOrNull(transaction: CheckpointTransaction): Promise<string | null> {
  const [genesis] = await transaction.execute<{ genesis_nonce: string | null }>(sql`
    SELECT genesis_nonce FROM audit_seals WHERE seal_no = 0
  `)

  return genesis?.genesis_nonce
    ? computeGenesisHash(Buffer.from(genesis.genesis_nonce, "hex")).toString("hex")
    : null
}
