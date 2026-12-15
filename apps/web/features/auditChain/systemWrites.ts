import { randomBytes } from "node:crypto"

import { sql } from "drizzle-orm"

import { type AuditSealerStatus, recordAuditSealerStatus } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { database } from "@/database"
import { auditSealedRows, auditSeals } from "@/database/schema"

import { AUDIT_ROW_COLUMNS, type AuditRowRecord, toAuditRowInput } from "./auditRowColumns"
import {
  AUDIT_SEALER_LOCK_ID,
  readClockMicros,
  type SealTransaction,
  timestampFromMicros
} from "./chainTransaction"
import {
  advanceWatermark,
  chooseWatermarkBound,
  computeChainHash,
  computeGenesisHash,
  hashSealBatch,
  isHorizonBehindSeal,
  SEAL_BATCH_SIZE,
  type WatermarkCandidate
} from "./services"

// A busy pass leaves the status to the pass that holds the chain, so it records nothing.
const BUSY_PASS: FinishedPass = { result: { status: "busy" }, sealerStatus: null }

// Below the 5-second schedule, so a pass ends before the next tick is due and ticks never pile up
// behind a slow one.
const PASS_BUDGET_MS = 4_000

type LastSeal = {
  seal_no: string
  epoch: number
  horizon: string
  chain_hash: string
  watermark: string
  watermark_candidate_seq: string
  watermark_candidate_xid: string
}

type SealChain = {
  sealNo: bigint
  epoch: number
  previousChainHash: Buffer
  genesisNonce: Buffer | null
  watermark: string
}

type PassContext = {
  horizon: string
  bound: string
  candidate: WatermarkCandidate
  batchSize: number
  budgetMs: number
}

type StallReason = "horizon_behind_seal" | "unencodable_row"

type PassOutcome = {
  stalled: StallReason | null
  watermark: string
  seals: number
  rows: number
}

export type AuditSealingPassResult =
  | { status: "busy" }
  | { status: "stalled"; reason: StallReason; seals: number; rows: number; watermark: string }
  | { status: "sealed"; seals: number; rows: number; watermark: string }

type AuditSealingPassOptions = {
  batchSize?: number
  budgetMs?: number
}

type FinishedPass = {
  result: AuditSealingPassResult
  sealerStatus: AuditSealerStatus | null
}

// One pass of `audit.seal.sweep` (design "Sealer"). It seals, in `seq` order, the rows every
// transaction below the horizon committed, reading only above the current epoch's watermark, and
// writes one seal per batch. A pass that cannot move on stops with an error and the stalled status
// rather than guessing: a horizon below the last seal's, or a row the encoding refuses.
//
// The watermark is contiguous: every row that will ever exist with `seq` at or below it is sealed.
// A low `seq` can still belong to an open transaction, so it is not the highest sealed `seq`. The
// sequence's last value, read before the pass's snapshot, is a `WatermarkCandidate` with the pass's
// own transaction id (`services/seal.ts`); a pass whose horizon has reached that id knows every row
// up to that `seq` is committed or gone, so the watermark moves up to it, short of the first such
// row still unsealed.
export async function runAuditSealingPass(
  options: AuditSealingPassOptions = {}
): Promise<AuditSealingPassResult> {
  // Outside the pass's transaction and before it, so the snapshot is taken after this read.
  const sequenceBound = await readSequenceBound()
  const pass = await database.transaction(
    (transaction) =>
      sealInTransaction(transaction, sequenceBound, {
        batchSize: options.batchSize ?? SEAL_BATCH_SIZE,
        budgetMs: options.budgetMs ?? PASS_BUDGET_MS
      }),
    { isolationLevel: "repeatable read" }
  )

  // After the commit: a status recorded inside the transaction would report seals a failed commit
  // took back, and would keep the sealer's lock held while Redis answers.
  if (pass.sealerStatus) await recordAuditSealerStatus(pass.sealerStatus)

  return pass.result
}

async function sealInTransaction(
  transaction: SealTransaction,
  sequenceBound: string,
  limits: Pick<PassContext, "batchSize" | "budgetMs">
): Promise<FinishedPass> {
  // One statement, so the snapshot it takes comes before the transaction id it assigns, and in an
  // idle database the two are equal: the pass's own candidate is then cashed at once.
  const [snapshot] = await transaction.execute<{
    acquired: boolean
    horizon: string
    xid: string
  }>(sql`
    SELECT pg_try_advisory_xact_lock(${AUDIT_SEALER_LOCK_ID}::bigint) AS acquired,
      pg_snapshot_xmin(pg_current_snapshot())::text AS horizon,
      pg_current_xact_id()::text AS xid
  `)

  if (!snapshot?.acquired) return BUSY_PASS

  const lastSeal = await readLastSeal(transaction)

  // The snapshot is taken by the statement that takes the lock, so a pass that committed and let
  // go of the lock in between is invisible to it. Read outside the snapshot while holding the lock,
  // the last seal number is the latest committed one; a different one means this pass would build
  // on a stale chain, so it leaves the rows to the next tick.
  if ((await readCommittedLastSealNo()) !== (lastSeal?.seal_no ?? null)) {
    return BUSY_PASS
  }

  if (lastSeal && isHorizonBehindSeal(snapshot.horizon, lastSeal.horizon)) {
    logger.error(
      {
        action: "audit.seal.sweep",
        horizon: snapshot.horizon,
        sealNo: lastSeal.seal_no,
        sealHorizon: lastSeal.horizon
      },
      "Audit sealing stopped: the horizon is below the current epoch's last seal"
    )

    return finishPass(transaction, {
      stalled: "horizon_behind_seal",
      watermark: lastSeal.watermark,
      seals: 0,
      rows: 0
    })
  }

  const watermark = lastSeal?.watermark ?? "0"
  const candidate = { seq: sequenceBound, xid: snapshot.xid }
  const context: PassContext = {
    horizon: snapshot.horizon,
    bound: chooseWatermarkBound({
      watermark,
      horizon: snapshot.horizon,
      candidates: lastSeal
        ? [
            candidate,
            { seq: lastSeal.watermark_candidate_seq, xid: lastSeal.watermark_candidate_xid }
          ]
        : [candidate]
    }),
    candidate,
    ...limits
  }
  const chain: SealChain = lastSeal
    ? {
        sealNo: BigInt(lastSeal.seal_no) + 1n,
        epoch: lastSeal.epoch,
        previousChainHash: Buffer.from(lastSeal.chain_hash, "hex"),
        genesisNonce: null,
        watermark
      }
    : startChain()

  return sealBatches(transaction, context, chain)
}

async function sealBatches(
  transaction: SealTransaction,
  context: PassContext,
  chain: SealChain
): Promise<FinishedPass> {
  const startedAt = Date.now()

  let cursor = chain.watermark
  let seals = 0
  let rows = 0

  // At least one batch per pass, so a pass always makes progress whatever its budget.
  do {
    const selected = await selectSealableRows(transaction, cursor, context)
    const batch = selected.slice(0, context.batchSize)
    const lastRow = batch.at(-1)

    if (!lastRow) break

    const hashed = hashSealBatch(batch.map(toAuditRowInput))
    // Caught up only when nothing below the horizon is left: a pass that stops on its budget or on
    // a refused row has not, and verification bounds later seals by this flag
    // (`services/verify.ts`, `buildCompletenessBounds`).
    const caughtUp = selected.length <= context.batchSize && hashed.unencodable === null

    if (hashed.rows.length > 0) {
      await insertSeal(transaction, context, chain, { ...hashed, caughtUp })

      seals += 1
      rows += hashed.rows.length
    }

    if (hashed.unencodable) {
      // The problem names where the refused value sits, never the value.
      logger.error(
        {
          action: "audit.seal.sweep",
          seq: hashed.unencodable.seq,
          problem: hashed.unencodable.problem
        },
        "Audit sealing stopped: an audit row cannot be encoded"
      )

      return finishPass(transaction, {
        stalled: "unencodable_row",
        watermark: chain.watermark,
        seals,
        rows
      })
    }

    if (caughtUp) break

    cursor = lastRow.seq
  } while (Date.now() - startedAt < context.budgetMs)

  return finishPass(transaction, { stalled: null, watermark: chain.watermark, seals, rows })
}

// Seal 0 starts the chain from a fresh nonce: its previous chain hash is the genesis hash, which is
// the chain's identity.
function startChain(): SealChain {
  const genesisNonce = randomBytes(32)

  return {
    sealNo: 0n,
    epoch: 0,
    previousChainHash: computeGenesisHash(genesisNonce),
    genesisNonce,
    watermark: "0"
  }
}

async function insertSeal(
  transaction: SealTransaction,
  context: PassContext,
  chain: SealChain,
  hashed: ReturnType<typeof hashSealBatch> & { caughtUp: boolean }
): Promise<void> {
  const firstSeq = hashed.rows[0]?.seq ?? null
  const lastSeq = hashed.rows.at(-1)?.seq ?? null

  await transaction.insert(auditSealedRows).values(
    hashed.rows.map((row) => ({
      seq: Number(row.seq),
      sealNo: Number(chain.sealNo),
      encodingVersion: row.encodingVersion,
      rowHash: row.rowHash.toString("hex")
    }))
  )

  chain.watermark = advanceWatermark({
    watermark: chain.watermark,
    bound: context.bound,
    smallestUnsealedSeq: await selectSmallestUnsealedSeq(transaction, chain.watermark, context)
  })

  const sealedAtMicros = await readClockMicros(transaction)
  const chainHash = computeChainHash(chain.previousChainHash, {
    sealNo: chain.sealNo.toString(),
    epoch: String(chain.epoch),
    horizon: context.horizon,
    firstSeq,
    lastSeq,
    rowCount: String(hashed.rows.length),
    rowsDigest: hashed.rowsDigest,
    sealedAtMicros
  })

  await transaction.insert(auditSeals).values({
    sealNo: Number(chain.sealNo),
    epoch: chain.epoch,
    horizon: context.horizon,
    firstSeq: firstSeq === null ? null : Number(firstSeq),
    lastSeq: lastSeq === null ? null : Number(lastSeq),
    rowCount: hashed.rows.length,
    rowsDigest: hashed.rowsDigest.toString("hex"),
    chainHash: chainHash.toString("hex"),
    genesisNonce: chain.genesisNonce?.toString("hex") ?? null,
    sealedAt: timestampFromMicros(sealedAtMicros),
    watermark: Number(chain.watermark),
    watermarkCandidateSeq: Number(context.candidate.seq),
    watermarkCandidateXid: context.candidate.xid,
    caughtUp: hashed.caughtUp
  })

  chain.sealNo += 1n
  chain.previousChainHash = chainHash
  chain.genesisNonce = null
}

async function finishPass(
  transaction: SealTransaction,
  { stalled, watermark, seals, rows }: PassOutcome
): Promise<FinishedPass> {
  const [unsealed] = await transaction.execute<{ count: string; oldest_at: string | null }>(sql`
    SELECT count(*)::text AS count,
      floor(extract(epoch FROM min(a.created_at)))::bigint::text AS oldest_at
    FROM audit_logs a
    WHERE a.seq > ${watermark}::bigint
      AND NOT EXISTS (SELECT 1 FROM audit_sealed_rows s WHERE s.seq = a.seq)
  `)

  const sealerStatus = {
    unsealedRows: Number(unsealed?.count ?? 0),
    oldestUnsealedAt: unsealed?.oldest_at ? Number(unsealed.oldest_at) : null,
    stalled: stalled !== null
  }

  if (stalled) {
    return {
      result: { status: "stalled", reason: stalled, seals, rows, watermark },
      sealerStatus
    }
  }

  return { result: { status: "sealed", seals, rows, watermark }, sealerStatus }
}

async function readSequenceBound(): Promise<string> {
  // `last_value` is the last `seq` handed out once `is_called` is set; before the first `nextval`
  // nothing has been taken.
  const [sequence] = await database.execute<{ taken: string }>(sql`
    SELECT (CASE WHEN is_called THEN last_value ELSE last_value - 1 END)::text AS taken
    FROM audit_logs_seq_seq
  `)

  if (!sequence) throw new Error("The audit_logs sequence returned no row")

  return sequence.taken
}

async function readLastSeal(transaction: SealTransaction): Promise<LastSeal | null> {
  const [seal] = await transaction.execute<LastSeal>(sql`
    SELECT seal_no::text, epoch, horizon::text, chain_hash, watermark::text,
      watermark_candidate_seq::text, watermark_candidate_xid::text
    FROM audit_seals
    ORDER BY audit_seals.seal_no DESC
    LIMIT 1
  `)

  return seal ?? null
}

// Through the pool rather than the pass's transaction, so it reads the latest commit.
async function readCommittedLastSealNo(): Promise<string | null> {
  const [seal] = await database.execute<{ seal_no: string | null }>(sql`
    SELECT max(seal_no)::text AS seal_no FROM audit_seals
  `)

  return seal?.seal_no ?? null
}

// An index range on `seq` above the cursor, never a scan of the whole table (A45). Rows with
// `tx_id` at or above the horizon are left for a later pass: their transactions may still be open.
// It reads one row more than a batch, which tells the pass whether the batch is its last.
async function selectSealableRows(
  transaction: SealTransaction,
  cursor: string,
  context: PassContext
): Promise<AuditRowRecord[]> {
  return [...(await transaction.execute<AuditRowRecord>(sealableRowsQuery(cursor, context)))]
}

// Exported so `__tests__/sealer.integration.test.ts` can EXPLAIN the exact statement a pass runs.
export function sealableRowsQuery(
  cursor: string,
  context: Pick<PassContext, "horizon" | "batchSize">
) {
  return sql`
    SELECT ${AUDIT_ROW_COLUMNS}
    FROM audit_logs a
    WHERE a.seq > ${cursor}::bigint
      AND a.tx_id < ${context.horizon}::xid8
      AND NOT EXISTS (SELECT 1 FROM audit_sealed_rows s WHERE s.seq = a.seq)
    ORDER BY a.seq
    LIMIT ${context.batchSize + 1}
  `
}

async function selectSmallestUnsealedSeq(
  transaction: SealTransaction,
  watermark: string,
  context: PassContext
): Promise<string | null> {
  if (BigInt(context.bound) <= BigInt(watermark)) return null

  const [row] = await transaction.execute<{ seq: string | null }>(sql`
    SELECT min(a.seq)::text AS seq
    FROM audit_logs a
    WHERE a.seq > ${watermark}::bigint
      AND a.seq <= ${context.bound}::bigint
      AND NOT EXISTS (SELECT 1 FROM audit_sealed_rows s WHERE s.seq = a.seq)
  `)

  return row?.seq ?? null
}
