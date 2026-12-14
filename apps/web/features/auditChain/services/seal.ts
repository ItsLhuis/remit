import { computeRowsDigest, hashAuditRow } from "./chain"
import {
  AuditEncodingError,
  type AuditRowEncodingVersion,
  type AuditRowInput,
  CURRENT_AUDIT_ROW_ENCODING_VERSION
} from "./encoding"

// The most rows one seal holds. A pass seals in batches of this size and stops early only once
// nothing more is sealable, so a seal holding fewer rows ended a pass that caught up, which
// verification relies on (`checkSealRows` in `verify.ts`).
export const SEAL_BATCH_SIZE = 5_000

// A promise the sealer records on each seal and keeps until a pass can cash it: every row with
// `seq` at or below `seq` is committed or gone once the horizon reaches `xid`. `seq` is the
// sequence's last value, read before the pass's snapshot, and `xid` the pass's own transaction id,
// taken after it. The statement trigger `audit_logs_hold_transaction_id` makes every transaction
// hold its id before it takes a `seq`, so each one that took a `seq` up to `seq` holds an id below
// `xid`; a horizon at or above `xid` means every one of them had ended when the snapshot was taken,
// and the snapshot sees what they committed.
//
// Not the snapshot's `xmax`: Postgres sets it one past the latest completed transaction, so a
// transaction that took its id after that one and is still open is at or above `xmax` and missing
// from the snapshot's in-progress list, and a horizon equal to `xmax` would not wait for it.
export type WatermarkCandidate = {
  seq: string
  xid: string
}

export type SealedRowRecord = {
  seq: string
  encodingVersion: AuditRowEncodingVersion
  rowHash: Buffer
}

// `unencodableSeq` names the first row the encoding refused, and `rows` holds only the rows before
// it: a seal never skips a row, so it stops there and the next one cannot pass it either.
export type HashedSealBatch = {
  rows: SealedRowRecord[]
  rowsDigest: Buffer
  unencodable: { seq: string; problem: string } | null
}

// The highest `seq` at or below which this pass can know every row is final: the largest candidate
// whose `xid` the horizon has reached, and never less than the watermark already stored. The
// horizon is the pass's `pg_snapshot_xmin`: every transaction below it has ended, so a snapshot
// with that horizon sees every row those transactions committed.
export function chooseWatermarkBound(input: {
  watermark: string
  horizon: string
  candidates: readonly WatermarkCandidate[]
}): string {
  const horizon = BigInt(input.horizon)

  return input.candidates
    .filter((candidate) => BigInt(candidate.xid) <= horizon)
    .map((candidate) => candidate.seq)
    .reduce(maxDecimal, input.watermark)
}

// The next contiguous watermark: everything up to the bound is final, so it is sealed up to the
// first row at or below the bound still waiting, which is a row of a transaction at or above the
// horizon, past the pass's batch limit or refused by the encoding.
export function advanceWatermark(input: {
  watermark: string
  bound: string
  smallestUnsealedSeq: string | null
}): string {
  const sealedUpTo =
    input.smallestUnsealedSeq === null
      ? input.bound
      : minDecimal(input.bound, (BigInt(input.smallestUnsealedSeq) - 1n).toString())

  return maxDecimal(input.watermark, sealedUpTo)
}

// Within one epoch the horizon only moves forwards. A lower one means the database now runs on a
// cluster whose transaction ids start below the ones already sealed: a restore or a move by other
// means, which `remit:audit adopt` or `remit:restore` records as a new epoch.
export function isHorizonBehindSeal(horizon: string, sealHorizon: string): boolean {
  return BigInt(horizon) < BigInt(sealHorizon)
}

// Rows in `seq` order, as a seal holds them.
export function hashSealBatch(rowsInSeqOrder: readonly AuditRowInput[]): HashedSealBatch {
  const version = CURRENT_AUDIT_ROW_ENCODING_VERSION
  const rows: SealedRowRecord[] = []

  for (const row of rowsInSeqOrder) {
    try {
      rows.push({ seq: row.seq, encodingVersion: version, rowHash: hashAuditRow(row, version) })
    } catch (error) {
      if (!(error instanceof AuditEncodingError)) throw error

      return {
        rows,
        rowsDigest: computeRowsDigest(rows.map((sealed) => sealed.rowHash)),
        unencodable: { seq: row.seq, problem: error.message }
      }
    }
  }

  return {
    rows,
    rowsDigest: computeRowsDigest(rows.map((sealed) => sealed.rowHash)),
    unencodable: null
  }
}

function maxDecimal(left: string, right: string): string {
  return BigInt(left) >= BigInt(right) ? left : right
}

function minDecimal(left: string, right: string): string {
  return BigInt(left) <= BigInt(right) ? left : right
}
