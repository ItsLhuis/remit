import { sql } from "drizzle-orm"

import { database } from "@/database"

import { AUDIT_ROW_COLUMNS, type AuditRowRecord, toAuditRowInput } from "./auditRowColumns"
import { readClockMicros, type SealTransaction } from "./chainTransaction"
import {
  type AnchorSource,
  buildCompletenessBounds,
  checkCheckpoints,
  checkOrphanedRecords,
  checkSealLinks,
  checkSealRows,
  checkUnsealedRows,
  type CheckpointEntry,
  computeInstance,
  decideVerifyOutcome,
  findUnencodableRows,
  groupSealsForReading,
  indexSealHeads,
  parseCheckpointBody,
  parseCheckpointEntry,
  type SealedRowEvidence,
  type SealEvidence,
  type StoredCheckpoint,
  type StoredSigningKey,
  type UnsealedEvidence,
  type VerificationStart,
  type VerifyFinding,
  type VerifyOutcome
} from "./services"

const UNSEALED_BATCH_ROWS = 5_000

const NO_BOUND = { previous: null, caughtUpHorizon: null }

type SealRow = {
  seal_no: string
  epoch: string
  horizon: string
  first_seq: string | null
  last_seq: string | null
  row_count: string
  rows_digest: string
  chain_hash: string
  genesis_nonce: string | null
  sealed_at_micros: string
  caught_up: boolean
}

type SealedRowRecord = {
  seal_no: string
  seq: string
  encoding_version: number
  row_hash: string
}

type CheckpointRow = {
  checkpoint_no: string
  format: string
  instance: string
  audit_epoch: string
  audit_seal_no: string
  audit_last_seq: string | null
  audit_chain_hash: string
  audit_row_count: string
  created_at_micros: string
  key_id: string
  endorses_key_id: string | null
  signature: string
}

type UnsealedAge = NonNullable<UnsealedEvidence["oldest"]>

export type AuditChainVerification = {
  outcome: VerifyOutcome
  findings: VerifyFinding[]
  // The anchored checkpoint `since` started after, null when every seal was checked.
  since: VerificationStart | null
  checked: { seals: number; rows: number; checkpoints: number; anchorLines: number }
  head: { sealNo: string; lastSeq: string | null; chainHash: string } | null
}

export type VerifyAuditChainOptions = {
  loadAnchors: () => Promise<AnchorSource[]>
  since: boolean
}

// `remit:audit verify` (proposal section 10). The anchors are read before the database snapshot is
// taken: a line is appended only after its checkpoint commits (`takeDueAuditCheckpoint`), so the
// snapshot holds every checkpoint the lines name, and a checkpoint taken during the run cannot
// look like one the database lost. Every read after that runs in one REPEATABLE READ, read-only
// transaction, which holds no transaction id and so never holds back the sealer's horizon.
export async function verifyAuditChain(
  options: VerifyAuditChainOptions
): Promise<AuditChainVerification> {
  const anchors = await options.loadAnchors()

  return database.transaction(
    (transaction) => verifyInSnapshot(transaction, anchors, options.since),
    { isolationLevel: "repeatable read", accessMode: "read only" }
  )
}

// The newest stored checkpoint, signed, with the public key it names, as a backup archive records
// it when the backup takes no checkpoint of its own (`scripts/core/backup/executeBackup.ts`); null
// before the first. A stored checkpoint whose seal the database holds anchors a dump of it as well
// as one taken for it.
export async function getLatestAuditCheckpoint(): Promise<CheckpointEntry | null> {
  const [row] = await database.execute<CheckpointRow & { public_key: string | null }>(sql`
    SELECT c.checkpoint_no::text, c.format, c.instance, c.audit_epoch::text,
      c.audit_seal_no::text, c.audit_last_seq::text, c.audit_chain_hash,
      c.audit_row_count::text,
      (extract(epoch FROM c.created_at) * 1000000)::bigint::text AS created_at_micros, c.key_id,
      c.endorses_key_id, c.signature, k.public_key
    FROM evidence_checkpoints c
    LEFT JOIN audit_signing_keys k ON k.key_id = c.key_id
    ORDER BY c.checkpoint_no DESC
    LIMIT 1
  `)

  if (!row) return null

  return parseCheckpointEntry({
    kind: "checkpoint",
    body: toStoredCheckpoint(row).body,
    public_key: row.public_key,
    signature: row.signature
  })
}

async function verifyInSnapshot(
  transaction: SealTransaction,
  anchors: AnchorSource[],
  since: boolean
): Promise<AuditChainVerification> {
  const [seals, keys, checkpoints, orphans] = await Promise.all([
    readSeals(transaction),
    readSigningKeys(transaction),
    readCheckpoints(transaction),
    readOrphanedRecords(transaction)
  ])
  const anchored = checkCheckpoints({
    instance: computeInstance(seals),
    heads: indexSealHeads(seals),
    keys,
    checkpointsInOrder: checkpoints,
    anchors
  })
  const start = since ? anchored.latestAnchored : null
  const sealed = await verifySealedRows(transaction, seals, start)
  const unsealed = await readUnsealedEvidence(transaction)
  const findings = [
    ...checkSealLinks(seals, start),
    ...sealed.findings,
    ...checkOrphanedRecords(orphans),
    ...checkUnsealedRows(unsealed),
    ...anchored.findings
  ]
  const head = seals.at(-1)

  return {
    outcome: decideVerifyOutcome(findings),
    findings,
    since: start,
    checked: {
      seals: sealed.seals,
      rows: sealed.rows,
      checkpoints: checkpoints.length,
      anchorLines: anchored.anchorLines
    },
    head: head ? { sealNo: head.sealNo, lastSeq: head.lastSeq, chainHash: head.chainHash } : null
  }
}

async function verifySealedRows(
  transaction: SealTransaction,
  seals: readonly SealEvidence[],
  start: VerificationStart | null
): Promise<{ findings: VerifyFinding[]; seals: number; rows: number }> {
  const bounds = buildCompletenessBounds(seals)
  const findings: VerifyFinding[] = []
  let checkedSeals = 0
  let checkedRows = 0

  for (const group of groupSealsForReading(seals, start)) {
    const records = await readSealedRows(transaction, group)

    for (const seal of group) {
      const sealRecords = records.get(seal.sealNo) ?? []

      findings.push(...checkSealRows(seal, sealRecords, bounds.get(seal.sealNo) ?? NO_BOUND))
      checkedSeals += 1
      checkedRows += sealRecords.length
    }
  }

  return { findings, seals: checkedSeals, rows: checkedRows }
}

// Every ORDER BY here names its table: a bare `seal_no` would be the `seal_no::text` output
// column, which sorts seal 10 before seal 2.
async function readSeals(transaction: SealTransaction): Promise<SealEvidence[]> {
  const rows = await transaction.execute<SealRow>(sql`
    SELECT seal_no::text, epoch::text, horizon::text, first_seq::text, last_seq::text,
      row_count::text, rows_digest, chain_hash, genesis_nonce,
      (extract(epoch FROM sealed_at) * 1000000)::bigint::text AS sealed_at_micros, caught_up
    FROM audit_seals
    ORDER BY audit_seals.seal_no
  `)

  return rows.map(toSealEvidence)
}

async function readSigningKeys(transaction: SealTransaction): Promise<StoredSigningKey[]> {
  const rows = await transaction.execute<{ key_id: string; public_key: string }>(sql`
    SELECT key_id, public_key FROM audit_signing_keys
  `)

  return rows.map((row) => ({ keyId: row.key_id, publicKey: row.public_key }))
}

async function readCheckpoints(transaction: SealTransaction): Promise<StoredCheckpoint[]> {
  const rows = await transaction.execute<CheckpointRow>(sql`
    SELECT checkpoint_no::text, format, instance, audit_epoch::text, audit_seal_no::text,
      audit_last_seq::text, audit_chain_hash, audit_row_count::text,
      (extract(epoch FROM created_at) * 1000000)::bigint::text AS created_at_micros, key_id,
      endorses_key_id, signature
    FROM evidence_checkpoints
    ORDER BY evidence_checkpoints.checkpoint_no
  `)

  return rows.map(toStoredCheckpoint)
}

// Sealed-row records whose seal is gone. Neither table has a foreign key, so a deleted seal leaves
// its records behind rather than cascading them away.
async function readOrphanedRecords(
  transaction: SealTransaction
): Promise<{ sealNo: string; count: number }[]> {
  const rows = await transaction.execute<{ seal_no: string; count: number }>(sql`
    SELECT r.seal_no::text, count(*)::integer AS count
    FROM audit_sealed_rows r
    WHERE NOT EXISTS (SELECT 1 FROM audit_seals s WHERE s.seal_no = r.seal_no)
    GROUP BY r.seal_no
    ORDER BY r.seal_no
  `)

  return rows.map((row) => ({ sealNo: row.seal_no, count: row.count }))
}

// The records of a run of consecutive seals and the rows they name, by a range on the records'
// seal number index. A record whose seal is not in the run belongs to a deleted seal, which
// `readOrphanedRecords` reports, and is left out.
async function readSealedRows(
  transaction: SealTransaction,
  group: readonly SealEvidence[]
): Promise<Map<string, SealedRowEvidence[]>> {
  const first = group[0]?.sealNo ?? "0"
  const last = group.at(-1)?.sealNo ?? first
  const [records, rows] = await Promise.all([
    transaction.execute<SealedRowRecord>(sql`
      SELECT seal_no::text, seq::text, encoding_version, row_hash
      FROM audit_sealed_rows
      WHERE seal_no BETWEEN ${first}::bigint AND ${last}::bigint
      ORDER BY audit_sealed_rows.seal_no, audit_sealed_rows.seq
    `),
    transaction.execute<AuditRowRecord>(sql`
      SELECT ${AUDIT_ROW_COLUMNS}
      FROM audit_logs a
      WHERE a.seq IN (
        SELECT seq FROM audit_sealed_rows
        WHERE seal_no BETWEEN ${first}::bigint AND ${last}::bigint
      )
    `)
  ])
  const rowsBySeq = new Map(rows.map((row) => [row.seq, toAuditRowInput(row)]))
  const bySeal = new Map<string, SealedRowEvidence[]>(group.map((seal) => [seal.sealNo, []]))

  for (const record of records) {
    bySeal.get(record.seal_no)?.push({
      seq: record.seq,
      encodingVersion: record.encoding_version,
      rowHash: record.row_hash,
      row: rowsBySeq.get(record.seq) ?? null
    })
  }

  return bySeal
}

// Every row no seal holds, across the whole of `audit_logs` and not only above the watermark, so
// a row slipped in below it is found too.
async function readUnsealedEvidence(transaction: SealTransaction): Promise<UnsealedEvidence> {
  const [belowWatermark, nowMicros] = await Promise.all([
    transaction.execute<{ seq: string }>(sql`
      SELECT a.seq::text AS seq
      FROM audit_logs a
      WHERE a.seq <= (SELECT coalesce(max(watermark), 0) FROM audit_seals)
        AND NOT EXISTS (SELECT 1 FROM audit_sealed_rows s WHERE s.seq = a.seq)
      ORDER BY a.seq
    `),
    readClockMicros(transaction)
  ])
  const unencodable: string[] = []
  let count = 0
  let oldest: UnsealedEvidence["oldest"] = null
  let cursor = "0"

  for (;;) {
    const batch = await readUnsealedRows(transaction, cursor)
    const lastRow = batch.at(-1)

    if (!lastRow) break

    unencodable.push(...findUnencodableRows(batch.map(toAuditRowInput)))
    count += batch.length
    oldest = batch.map(toUnsealedAge).reduce(olderOf, oldest)
    cursor = lastRow.seq
  }

  return {
    belowWatermark: belowWatermark.map((row) => row.seq),
    count,
    oldest,
    unencodable,
    nowMicros
  }
}

async function readUnsealedRows(
  transaction: SealTransaction,
  cursor: string
): Promise<AuditRowRecord[]> {
  return [
    ...(await transaction.execute<AuditRowRecord>(sql`
      SELECT ${AUDIT_ROW_COLUMNS}
      FROM audit_logs a
      WHERE a.seq > ${cursor}::bigint
        AND NOT EXISTS (SELECT 1 FROM audit_sealed_rows s WHERE s.seq = a.seq)
      ORDER BY a.seq
      LIMIT ${UNSEALED_BATCH_ROWS}
    `))
  ]
}

function toUnsealedAge(row: AuditRowRecord): UnsealedAge {
  return { seq: row.seq, createdAtMicros: row.created_at_micros }
}

function olderOf(current: UnsealedAge | null, candidate: UnsealedAge): UnsealedAge {
  return current === null || BigInt(candidate.createdAtMicros) < BigInt(current.createdAtMicros)
    ? candidate
    : current
}

function toSealEvidence(row: SealRow): SealEvidence {
  return {
    sealNo: row.seal_no,
    epoch: row.epoch,
    horizon: row.horizon,
    firstSeq: row.first_seq,
    lastSeq: row.last_seq,
    rowCount: row.row_count,
    rowsDigest: row.rows_digest,
    chainHash: row.chain_hash,
    genesisNonce: row.genesis_nonce,
    sealedAtMicros: row.sealed_at_micros,
    caughtUp: row.caught_up
  }
}

function toStoredCheckpoint(row: CheckpointRow): StoredCheckpoint {
  return {
    checkpointNo: row.checkpoint_no,
    keyId: row.key_id,
    signature: row.signature,
    body: parseCheckpointBody({
      format: row.format,
      instance: row.instance,
      streams: {
        audit: {
          epoch: row.audit_epoch,
          seal_no: row.audit_seal_no,
          last_seq: row.audit_last_seq,
          chain_hash: row.audit_chain_hash,
          row_count: row.audit_row_count
        }
      },
      created_at: row.created_at_micros,
      key_id: row.key_id,
      // Absent rather than null: a body that never endorsed signed no `endorses` key at all.
      ...(row.endorses_key_id === null ? {} : { endorses: row.endorses_key_id })
    })
  }
}
