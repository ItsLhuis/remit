import { computeChainHash, computeGenesisHash, computeRowsDigest, hashAuditRow } from "./chain"
import {
  AUDIT_ROW_ENCODED_COLUMNS,
  AuditEncodingError,
  type AuditRowEncodingVersion,
  type AuditRowInput,
  CURRENT_AUDIT_ROW_ENCODING_VERSION
} from "./encoding"
import { SEAL_BATCH_SIZE } from "./seal"

// The sealer seals a committed row within seconds; only a write transaction that stays open holds
// one back. An unsealed row older than this means the sealer is stopped or stalled.
const STALLED_AFTER_MICROS = 5n * 60n * 1_000_000n

// How many sealed rows `remit:audit verify` reads and hashes at a time.
const READ_BATCH_ROWS = 5_000

const FINDING_SEVERITY = {
  row_edited: "tampering",
  row_deleted: "tampering",
  row_late: "tampering",
  row_unsealed_below_watermark: "tampering",
  seal_missing: "tampering",
  seal_rows_mismatch: "tampering",
  seal_chain_mismatch: "tampering",
  seal_epoch_regressed: "tampering",
  sealed_rows_orphaned: "tampering",
  checkpoint_missing: "tampering",
  checkpoint_signature_invalid: "tampering",
  checkpoint_key_missing: "tampering",
  checkpoint_key_untrusted: "tampering",
  checkpoint_seal_absent: "tampering",
  checkpoint_seal_mismatch: "tampering",
  checkpoint_row_count_mismatch: "tampering",
  checkpoint_instance_mismatch: "tampering",
  database_rolled_back: "tampering",
  anchor_log_broken: "tampering",
  anchor_signature_invalid: "tampering",
  anchor_key_unendorsed: "tampering",
  anchor_key_missing: "tampering",
  encoding_version_unknown: "unverifiable",
  anchor_log_missing: "unverifiable",
  anchor_log_torn: "unverifiable",
  anchor_unanchored: "unverifiable",
  sealer_stalled: "warning",
  row_unencodable: "warning",
  anchor_key_reset: "warning",
  anchor_forked: "warning",
  checkpoint_not_taken: "warning"
} as const satisfies Record<string, VerifyFindingSeverity>

const EXIT_CODES = { verified: 0, tampering: 1, unverifiable: 2 } as const

// Tampering means evidence contradicts the chain; unverifiable means some evidence could not be
// checked; a warning is a state the operator should know of that contradicts nothing.
export type VerifyFindingSeverity = "tampering" | "unverifiable" | "warning"

export type VerifyFindingCode = keyof typeof FINDING_SEVERITY

export type VerifyOutcome = keyof typeof EXIT_CODES

// Every field is present, null when it does not apply, so `--json` has one shape per finding.
// `seq`, `sealNo` and `checkpointNo` are decimal strings; `anchor` names an anchor source and
// `line` is 1-based within it; `count` is how many rows, seals or lines the finding covers.
export type VerifyFinding = {
  code: VerifyFindingCode
  severity: VerifyFindingSeverity
  seq: string | null
  sealNo: string | null
  checkpointNo: string | null
  anchor: string | null
  line: number | null
  count: number | null
}

export type VerifyFindingSubject = Partial<Omit<VerifyFinding, "code" | "severity">>

// One `audit_seals` row. Integers are decimal strings and hashes lower-case hex, as stored.
// `passXid` is the sealing pass's own transaction id (`watermark_candidate_xid`), the same on every
// seal one pass wrote.
export type SealEvidence = {
  sealNo: string
  epoch: string
  horizon: string
  firstSeq: string | null
  lastSeq: string | null
  rowCount: string
  rowsDigest: string
  chainHash: string
  genesisNonce: string | null
  sealedAtMicros: string
  passXid: string
}

// One `audit_sealed_rows` record with the `audit_logs` row of its `seq`, null when that row is gone.
export type SealedRowEvidence = {
  seq: string
  encodingVersion: number
  rowHash: string
  row: AuditRowInput | null
}

// A trusted checkpoint's head: verification starts after it, taking its chain hash as given.
export type VerificationStart = {
  sealNo: string
  chainHash: string
}

// What bounds the rows a seal may hold (`buildCompletenessBounds`).
export type CompletenessBound = {
  previous: { horizon: string; lastSeq: string | null } | null
  caughtUpHorizon: string | null
}

export type SealHead = {
  epoch: string
  lastSeq: string | null
  chainHash: string
  cumulativeRowCount: string
}

export type UnsealedEvidence = {
  belowWatermark: readonly string[]
  count: number
  oldest: { seq: string; createdAtMicros: string } | null
  unencodable: readonly string[]
  nowMicros: string
}

export function createFinding(
  code: VerifyFindingCode,
  subject: VerifyFindingSubject = {}
): VerifyFinding {
  return {
    code,
    severity: FINDING_SEVERITY[code],
    seq: subject.seq ?? null,
    sealNo: subject.sealNo ?? null,
    checkpointNo: subject.checkpointNo ?? null,
    anchor: subject.anchor ?? null,
    line: subject.line ?? null,
    count: subject.count ?? null
  }
}

// Any tampering decides the outcome; otherwise anything left unchecked does. Warnings never do.
export function decideVerifyOutcome(findings: readonly VerifyFinding[]): VerifyOutcome {
  if (findings.some((finding) => finding.severity === "tampering")) return "tampering"
  if (findings.some((finding) => finding.severity === "unverifiable")) return "unverifiable"

  return "verified"
}

export function verifyExitCode(outcome: VerifyOutcome): number {
  return EXIT_CODES[outcome]
}

// The chain's identity, the genesis hash seal 0's nonce starts it from; null when seal 0 is gone.
export function computeInstance(seals: readonly SealEvidence[]): string | null {
  const nonce = seals.find((seal) => seal.sealNo === "0")?.genesisNonce ?? null

  return genesisHashOf(nonce)?.toString("hex") ?? null
}

// Each seal's head as a checkpoint names it. A checkpoint's `row_count` counts every row sealed up
// to and including its seal, so the count here sums the stored counts of every seal up to it; a
// seal removed below it changes the sum.
export function indexSealHeads(seals: readonly SealEvidence[]): Map<string, SealHead> {
  const heads = new Map<string, SealHead>()
  let cumulative = 0n

  for (const seal of seals) {
    cumulative += BigInt(seal.rowCount)
    heads.set(seal.sealNo, {
      epoch: seal.epoch,
      lastSeq: seal.lastSeq,
      chainHash: seal.chainHash,
      cumulativeRowCount: cumulative.toString()
    })
  }

  return heads
}

// Seals in `seal_no` order, every seal after `start` checked against its predecessor: a missing
// number, an epoch that goes back, or a chain hash that does not follow from the previous seal's
// and this seal's header. A seal after a gap has no predecessor to check its link against.
export function checkSealLinks(
  sealsInOrder: readonly SealEvidence[],
  start: VerificationStart | null
): VerifyFinding[] {
  const findings: VerifyFinding[] = []
  let previous: SealEvidence | null = null

  for (const seal of sealsInOrder) {
    if (start === null || BigInt(seal.sealNo) > BigInt(start.sealNo)) {
      findings.push(...checkSealLink(seal, previous))
    }

    previous = seal
  }

  return findings
}

// The bound each seal's rows must respect, from the seals before it in the same epoch (design
// "Sealer", completeness invariant). A pass seals, in `seq` order above its cursor, every row whose
// transaction ended below its horizon, so a later seal cannot hold a row below an earlier seal's
// horizon and at or below its last `seq`. A pass that caught up sealed every such row whatever its
// `seq`: after it, no row below its horizon can be sealed at all. A pass caught up when its last
// seal holds fewer than `SEAL_BATCH_SIZE` rows; one whose last seal is full may have stopped on its
// time budget, so its horizon bounds nothing beyond its last `seq`. A gap in the numbers ends what
// is known of the epoch.
export function buildCompletenessBounds(
  sealsInOrder: readonly SealEvidence[]
): Map<string, CompletenessBound> {
  const bounds = new Map<string, CompletenessBound>()
  let previous: SealEvidence | null = null
  let caughtUpHorizon: string | null = null

  for (const seal of sealsInOrder) {
    const before = previous && followsInEpoch(previous, seal) ? previous : null

    if (!before) caughtUpHorizon = null
    else if (before.passXid !== seal.passXid && BigInt(before.rowCount) < SEAL_BATCH_SIZE) {
      caughtUpHorizon = before.horizon
    }

    bounds.set(seal.sealNo, {
      previous: before ? { horizon: before.horizon, lastSeq: before.lastSeq } : null,
      caughtUpHorizon
    })
    previous = seal
  }

  return bounds
}

// One seal's records against its rows and its header. The records are in `seq` order, as the
// seal's digest covers them.
export function checkSealRows(
  seal: SealEvidence,
  recordsInSeqOrder: readonly SealedRowEvidence[],
  bound: CompletenessBound
): VerifyFinding[] {
  const findings = recordsInSeqOrder.flatMap((record) => checkSealedRow(seal, record, bound))

  if (!recordsMatchSeal(seal, recordsInSeqOrder)) {
    findings.push(createFinding("seal_rows_mismatch", { sealNo: seal.sealNo }))
  }

  return findings
}

// Consecutive seals after `start` whose stored counts add up to at most `READ_BATCH_ROWS`, so one
// read holds a bounded number of rows; a seal larger than that, which only a rewritten count can
// claim, is read on its own.
export function groupSealsForReading(
  sealsInOrder: readonly SealEvidence[],
  start: VerificationStart | null
): SealEvidence[][] {
  const groups: SealEvidence[][] = []
  let group: SealEvidence[] = []
  let rows = 0

  for (const seal of sealsInOrder) {
    if (start !== null && BigInt(seal.sealNo) <= BigInt(start.sealNo)) continue

    const sealRows = Number(seal.rowCount)

    if (group.length > 0 && rows + sealRows > READ_BATCH_ROWS) {
      groups.push(group)
      group = []
      rows = 0
    }

    group.push(seal)
    rows += sealRows
  }

  if (group.length > 0) groups.push(group)

  return groups
}

export function checkOrphanedRecords(
  orphans: readonly { sealNo: string; count: number }[]
): VerifyFinding[] {
  return orphans.map((orphan) =>
    createFinding("sealed_rows_orphaned", { sealNo: orphan.sealNo, count: orphan.count })
  )
}

// The `seq` of each unsealed row the current encoding refuses. The sealer stops at the first of
// them and seals nothing after it, so each is reported rather than thrown.
export function findUnencodableRows(rows: readonly AuditRowInput[]): string[] {
  return rows
    .filter((row) => !canEncode(row, CURRENT_AUDIT_ROW_ENCODING_VERSION))
    .map((row) => row.seq)
}

// Rows no seal holds. Below the watermark none may exist: every row at or below it is sealed, so
// one there was written around the triggers after its range was sealed, and no pass will ever
// seal it. Above it they wait for the sealer, which is stalled once the oldest has waited too long.
export function checkUnsealedRows(evidence: UnsealedEvidence): VerifyFinding[] {
  const findings = [
    ...evidence.belowWatermark.map((seq) => createFinding("row_unsealed_below_watermark", { seq })),
    ...evidence.unencodable.map((seq) => createFinding("row_unencodable", { seq }))
  ]
  const { oldest } = evidence

  if (
    oldest &&
    BigInt(evidence.nowMicros) - BigInt(oldest.createdAtMicros) >= STALLED_AFTER_MICROS
  ) {
    findings.push(createFinding("sealer_stalled", { seq: oldest.seq, count: evidence.count }))
  }

  return findings
}

function checkSealLink(seal: SealEvidence, previous: SealEvidence | null): VerifyFinding[] {
  const sealNo = BigInt(seal.sealNo)
  const expected = previous ? BigInt(previous.sealNo) + 1n : 0n

  if (sealNo > expected) {
    return [
      createFinding("seal_missing", {
        sealNo: expected.toString(),
        count: Number(sealNo - expected)
      })
    ]
  }

  const findings: VerifyFinding[] = []

  if (previous && BigInt(seal.epoch) < BigInt(previous.epoch)) {
    findings.push(createFinding("seal_epoch_regressed", { sealNo: seal.sealNo }))
  }

  if (!chainLinkHolds(seal, previous)) {
    findings.push(createFinding("seal_chain_mismatch", { sealNo: seal.sealNo }))
  }

  return findings
}

// Seal 0 links to the genesis hash of the nonce it records, every later seal to the stored chain
// hash of the seal before it.
function chainLinkHolds(seal: SealEvidence, previous: SealEvidence | null): boolean {
  const previousChainHash = previous
    ? Buffer.from(previous.chainHash, "hex")
    : genesisHashOf(seal.genesisNonce)

  if (!previousChainHash) return false

  const chainHash = computeChainHash(previousChainHash, {
    sealNo: seal.sealNo,
    epoch: seal.epoch,
    horizon: seal.horizon,
    firstSeq: seal.firstSeq,
    lastSeq: seal.lastSeq,
    rowCount: seal.rowCount,
    rowsDigest: Buffer.from(seal.rowsDigest, "hex"),
    sealedAtMicros: seal.sealedAtMicros
  })

  return chainHash.toString("hex") === seal.chainHash
}

function genesisHashOf(nonce: string | null): Buffer | null {
  return nonce ? computeGenesisHash(Buffer.from(nonce, "hex")) : null
}

function followsInEpoch(previous: SealEvidence, seal: SealEvidence): boolean {
  return previous.epoch === seal.epoch && BigInt(previous.sealNo) + 1n === BigInt(seal.sealNo)
}

function checkSealedRow(
  seal: SealEvidence,
  record: SealedRowEvidence,
  bound: CompletenessBound
): VerifyFinding[] {
  const subject = { seq: record.seq, sealNo: seal.sealNo }

  if (!record.row) return [createFinding("row_deleted", subject)]

  if (!isEncodingVersion(record.encodingVersion)) {
    return [createFinding("encoding_version_unknown", subject)]
  }

  const findings: VerifyFinding[] = []

  if (!rowHashHolds(record.row, record.encodingVersion, record.rowHash)) {
    findings.push(createFinding("row_edited", subject))
  }

  if (isLateRow(record.row, bound)) findings.push(createFinding("row_late", subject))

  return findings
}

// A row that now fails to encode was encodable when it was sealed, so it was edited since.
function rowHashHolds(
  row: AuditRowInput,
  version: AuditRowEncodingVersion,
  rowHash: string
): boolean {
  try {
    return hashAuditRow(row, version).toString("hex") === rowHash
  } catch (error) {
    if (error instanceof AuditEncodingError) return false

    throw error
  }
}

function canEncode(row: AuditRowInput, version: AuditRowEncodingVersion): boolean {
  try {
    hashAuditRow(row, version)

    return true
  } catch (error) {
    if (error instanceof AuditEncodingError) return false

    throw error
  }
}

function isLateRow(row: AuditRowInput, bound: CompletenessBound): boolean {
  const txId = BigInt(row.txId)
  const { previous, caughtUpHorizon } = bound

  if (caughtUpHorizon !== null && txId < BigInt(caughtUpHorizon)) return true
  const previousLastSeq = previous?.lastSeq ?? null

  if (!previous || previousLastSeq === null) return false

  return txId < BigInt(previous.horizon) && BigInt(row.seq) <= BigInt(previousLastSeq)
}

// The records must be exactly the rows the seal's header names: their count, their first and last
// `seq`, and the digest of their stored hashes. A record removed or added changes one of them.
function recordsMatchSeal(seal: SealEvidence, records: readonly SealedRowEvidence[]): boolean {
  const digest = computeRowsDigest(records.map((record) => Buffer.from(record.rowHash, "hex")))

  return (
    String(records.length) === seal.rowCount &&
    (records[0]?.seq ?? null) === seal.firstSeq &&
    (records.at(-1)?.seq ?? null) === seal.lastSeq &&
    digest.toString("hex") === seal.rowsDigest
  )
}

function isEncodingVersion(version: number): version is AuditRowEncodingVersion {
  return Object.hasOwn(AUDIT_ROW_ENCODED_COLUMNS, version)
}
