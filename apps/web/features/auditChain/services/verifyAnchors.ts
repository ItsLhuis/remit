import {
  type AnchorLine,
  canonicalizeCheckpointBody,
  checkAnchorLog,
  type CheckpointBody,
  type CheckpointEntry,
  computeKeyId,
  explainsCheckpoint,
  type ForkBody,
  verifyAnchorStatementSignature,
  verifyCheckpointSignature
} from "./checkpoint"
import {
  createFinding,
  type SealHead,
  type VerificationStart,
  type VerifyFinding,
  type VerifyFindingCode,
  type VerifyFindingSubject
} from "./verify"

// Where checkpoints were anchored outside the database: the instance's own anchor log, another
// copy of anchor lines (`--anchor <file>`), or a backup archive and the checkpoint its manifest
// carries. `text` is the whole file, null when it does not exist. An archive of format 2, or one of
// format 3 taken before anything was sealed, carries no checkpoint, so it anchors nothing.
export type AnchorSource =
  | { kind: "log" | "file"; name: string; text: string | null }
  | { kind: "archive"; name: string; checkpoint: CheckpointEntry }
  | { kind: "unanchored_archive"; name: string }

export type AnchorLogHead = {
  latest: CheckpointBody | null
  keyIds: ReadonlySet<string>
}

// A stored checkpoint: `body` is null when its columns fall outside the checkpoint format.
export type StoredCheckpoint = {
  checkpointNo: string
  keyId: string
  body: CheckpointBody | null
  signature: string
}

export type StoredSigningKey = {
  keyId: string
  publicKey: string
}

export type CheckpointEvidence = {
  instance: string | null
  heads: ReadonlyMap<string, SealHead>
  keys: readonly StoredSigningKey[]
  checkpointsInOrder: readonly StoredCheckpoint[]
  anchors: readonly AnchorSource[]
}

export type CheckpointVerification = {
  findings: VerifyFinding[]
  anchorLines: number
  // The newest anchored checkpoint that the database still holds and reproduces: where `--since`
  // starts.
  latestAnchored: VerificationStart | null
}

type CheckpointLine = Extract<AnchorLine, { kind: "checkpoint" }>

type StatementLine = Exclude<AnchorLine, CheckpointLine>

type ForkAt = { line: number; body: ForkBody }

type AnchorAt = { anchor: string; line: number }

type CheckContext = {
  evidence: CheckpointEvidence
  databaseKeys: ReadonlyMap<string, string>
  storedBodies: ReadonlySet<string>
}

// What a walk over one source's lines learns: the keys it trusts, the checkpoint lines it trusts,
// and the signed `fork` lines with what each names.
type AnchorWalk = {
  trustedKeys: Set<string>
  reportedKeys: Set<string>
  candidates: { line: number; body: CheckpointBody }[]
  forks: ForkAt[]
  findings: VerifyFinding[]
}

type SourceResult = {
  kind: AnchorSource["kind"]
  findings: VerifyFinding[]
  lines: number
  trustedKeys: ReadonlySet<string>
  matches: VerificationStart[]
}

// Every stored checkpoint and every anchored one against the chain, and the keys that signed them
// (proposal section 8). A key is trusted only when the database's `audit_signing_keys` and the
// anchor log agree on it: the log trusts the key of its first line, a later key once a checkpoint
// line signed by a trusted key endorses it (`remit:audit rotate-key`), and a key a signed
// `key_reset` line introduces, which is reported as a warning; a key that appears with none
// of these is an unendorsed change. Endorsing a key adds it and retires none: a worker still
// running on the old key keeps signing until it restarts. The public key a line carries is never
// trusted on its own: `verifyCheckpointSignature` binds it to the key id the body names.
//
// An anchored checkpoint the database no longer reproduces is tampering unless a trusted `fork`
// line after it names it as superseded (`explainsCheckpoint`): a restore appends one when it puts an
// older database in place.
export function checkCheckpoints(evidence: CheckpointEvidence): CheckpointVerification {
  const context: CheckContext = {
    evidence,
    databaseKeys: new Map(evidence.keys.map((key) => [key.keyId, key.publicKey])),
    storedBodies: new Set(
      evidence.checkpointsInOrder.flatMap((checkpoint) =>
        checkpoint.body ? [canonicalizeCheckpointBody(checkpoint.body)] : []
      )
    )
  }
  const sources = evidence.anchors.map((source) => checkAnchorSource(source, context))
  const logKeys = sources.find((source) => source.kind === "log")?.trustedKeys ?? new Set()
  const matches = sources.flatMap((source) => source.matches)

  return {
    findings: [
      ...sources.flatMap((source) => source.findings),
      ...checkStoredCheckpoints(context, logKeys)
    ],
    anchorLines: sources.reduce((total, source) => total + source.lines, 0),
    latestAnchored: matches.reduce<VerificationStart | null>(
      (latest, match) =>
        latest === null || BigInt(match.sealNo) > BigInt(latest.sealNo) ? match : latest,
      null
    )
  }
}

// What a restore needs from the anchor log before it forks it: the newest anchored checkpoint, which
// its `fork` line names as superseded, and every key a line carries, so a restore can flag an
// archive signed by a key the log never saw. Only the lines before a break count, as in
// verification.
export function readAnchorLogHead(text: string | null): AnchorLogHead {
  const lines = readAnchorLines("", text ?? "").lines
  const latest = lines.findLast((line) => line.kind === "checkpoint")

  return {
    latest: latest?.kind === "checkpoint" ? latest.body : null,
    keyIds: new Set(lines.map((line) => computeKeyId(Buffer.from(line.public_key, "base64"))))
  }
}

// Complete lines, and whether the text ends in a line with no newline, which only a crash while
// appending leaves (`appendAnchorLine` in `lib/auditChain/anchorLog.ts`).
export function splitAnchorText(text: string): { lines: string[]; torn: boolean } {
  if (text === "") return { lines: [], torn: false }

  const lines = text.split("\n")
  const last = lines.pop()

  return { lines, torn: last !== "" }
}

function checkAnchorSource(source: AnchorSource, context: CheckContext): SourceResult {
  if (source.kind === "unanchored_archive") {
    return {
      kind: source.kind,
      findings: [createFinding("anchor_unanchored", { anchor: source.name })],
      lines: 0,
      trustedKeys: new Set(),
      matches: []
    }
  }

  const { lines, findings } =
    source.kind === "archive"
      ? readArchiveCheckpoint(source.checkpoint)
      : readAnchorLines(source.name, source.text ?? "")

  if (lines.length === 0 && context.evidence.checkpointsInOrder.length > 0) {
    findings.push(createFinding("anchor_log_missing", { anchor: source.name }))
  }

  const walk = walkAnchorLines(lines, source.name, context.databaseKeys)
  const compared = compareAnchoredCheckpoints(walk, source.name, context)

  return {
    kind: source.kind,
    findings: [...findings, ...walk.findings, ...compared.findings],
    lines: lines.length,
    trustedKeys: walk.trustedKeys,
    matches: compared.matches
  }
}

// An archive's checkpoint reads as a log of one line: its key is the root of that source's trust,
// which the database's `audit_signing_keys` must still hold.
function readArchiveCheckpoint(checkpoint: CheckpointEntry): {
  lines: AnchorLine[]
  findings: VerifyFinding[]
} {
  return { lines: [{ ...checkpoint, prev: null }], findings: [] }
}

// The lines before the first break in the hash links; the lines from the break on are not
// evidence of anything.
function readAnchorLines(
  anchor: string,
  text: string
): { lines: AnchorLine[]; findings: VerifyFinding[] } {
  const { lines: texts, torn } = splitAnchorText(text)
  const findings: VerifyFinding[] = []

  if (torn) findings.push(createFinding("anchor_log_torn", { anchor, line: texts.length + 1 }))

  const check = checkAnchorLog(texts)

  if (check.intact) return { lines: check.lines, findings }

  findings.push(createFinding("anchor_log_broken", { anchor, line: check.brokenAt + 1 }))

  const before = checkAnchorLog(texts.slice(0, check.brokenAt))

  return { lines: before.intact ? before.lines : [], findings }
}

function walkAnchorLines(
  lines: readonly AnchorLine[],
  anchor: string,
  databaseKeys: ReadonlyMap<string, string>
): AnchorWalk {
  const walk: AnchorWalk = {
    trustedKeys: new Set(),
    reportedKeys: new Set(),
    candidates: [],
    forks: [],
    findings: []
  }

  lines.forEach((line, index) => {
    const at = { anchor, line: index + 1 }

    if (line.kind === "checkpoint") readCheckpointLine(walk, line, at, databaseKeys)
    else readStatementLine(walk, line, at)
  })

  return walk
}

function readCheckpointLine(
  walk: AnchorWalk,
  line: CheckpointLine,
  at: AnchorAt,
  databaseKeys: ReadonlyMap<string, string>
): void {
  if (!verifyCheckpointSignature(line.body, line.public_key, line.signature)) {
    walk.findings.push(createFinding("anchor_signature_invalid", at))

    return
  }

  const keyId = line.body.key_id

  if (!trustKey(walk, keyId)) {
    reportKeyOnce(walk, "anchor_key_unendorsed", keyId, at)

    return
  }

  if (line.body.endorses !== undefined) walk.trustedKeys.add(line.body.endorses)

  if (databaseKeys.has(keyId)) walk.candidates.push({ line: at.line, body: line.body })
  else reportKeyOnce(walk, "anchor_key_missing", keyId, at)
}

// A `key_reset` line is signed by the key it introduces, which needs no endorsement (A38). A
// `fork` line must be signed by a key the log already trusts.
function readStatementLine(walk: AnchorWalk, line: StatementLine, at: AnchorAt): void {
  if (!verifyAnchorStatementSignature(line.kind, line.body, line.public_key, line.signature)) {
    walk.findings.push(createFinding("anchor_signature_invalid", at))

    return
  }

  const keyId = computeKeyId(Buffer.from(line.public_key, "base64"))

  if (line.kind === "key_reset") {
    walk.trustedKeys.add(keyId)
    walk.findings.push(createFinding("anchor_key_reset", at))

    return
  }

  if (trustKey(walk, keyId)) walk.forks.push({ line: at.line, body: line.body })
  else reportKeyOnce(walk, "anchor_key_unendorsed", keyId, at)
}

// The first key a log meets is the one it trusts from then on.
function trustKey(walk: AnchorWalk, keyId: string): boolean {
  if (walk.trustedKeys.size === 0) walk.trustedKeys.add(keyId)

  return walk.trustedKeys.has(keyId)
}

function reportKeyOnce(
  walk: AnchorWalk,
  code: VerifyFindingCode,
  keyId: string,
  at: AnchorAt
): void {
  const key = `${code}:${keyId}`

  if (walk.reportedKeys.has(key)) return

  walk.reportedKeys.add(key)
  walk.findings.push(createFinding(code, at))
}

function compareAnchoredCheckpoints(
  walk: AnchorWalk,
  anchor: string,
  context: CheckContext
): { findings: VerifyFinding[]; matches: VerificationStart[] } {
  const findings: VerifyFinding[] = []
  const matches: VerificationStart[] = []
  const explainedByFork = new Map<number, number>()

  for (const candidate of walk.candidates) {
    const isStored = context.storedBodies.has(canonicalizeCheckpointBody(candidate.body))
    const mismatch = compareWithChain(candidate.body, context.evidence)
    const forkLine = walk.forks.find(
      (fork) => fork.line > candidate.line && explainsCheckpoint(fork.body, candidate.body)
    )?.line

    if (mismatch === null && isStored) {
      const { seal_no: sealNo, chain_hash: chainHash } = candidate.body.streams.audit

      matches.push({ sealNo, chainHash })
    } else if (forkLine === undefined) {
      findings.push(
        createFinding(classifyAnchoredMismatch(mismatch, isStored), {
          anchor,
          line: candidate.line
        })
      )
    } else {
      explainedByFork.set(forkLine, (explainedByFork.get(forkLine) ?? 0) + 1)
    }
  }

  for (const [line, count] of explainedByFork) {
    findings.push(createFinding("anchor_forked", { anchor, line, count }))
  }

  return { findings, matches }
}

// An anchored checkpoint the database never held, naming a seal it does not have, means the
// database predates the checkpoint: it was rolled back outside `remit:restore`. One it held whose
// seal is gone was truncated. One whose seal still holds was removed from `evidence_checkpoints`.
function classifyAnchoredMismatch(
  mismatch: VerifyFindingCode | null,
  isStored: boolean
): VerifyFindingCode {
  if (mismatch === null) return "checkpoint_missing"
  if (mismatch === "checkpoint_seal_absent" && !isStored) return "database_rolled_back"

  return mismatch
}

function checkStoredCheckpoints(
  context: CheckContext,
  logKeys: ReadonlySet<string>
): VerifyFinding[] {
  const { checkpointsInOrder } = context.evidence

  return [
    ...checkCheckpointNumbers(checkpointsInOrder),
    ...checkpointsInOrder.flatMap((checkpoint) =>
      checkStoredCheckpoint(checkpoint, context, logKeys)
    )
  ]
}

function checkCheckpointNumbers(checkpointsInOrder: readonly StoredCheckpoint[]): VerifyFinding[] {
  const findings: VerifyFinding[] = []
  let expected = 0n

  for (const checkpoint of checkpointsInOrder) {
    const checkpointNo = BigInt(checkpoint.checkpointNo)

    if (checkpointNo > expected) {
      findings.push(
        createFinding("checkpoint_missing", {
          checkpointNo: expected.toString(),
          count: Number(checkpointNo - expected)
        })
      )
    }

    expected = checkpointNo + 1n
  }

  return findings
}

// A stored checkpoint is checked under the stored key it names, and that key must be one the
// instance's anchor log trusts once the log trusts any.
function checkStoredCheckpoint(
  checkpoint: StoredCheckpoint,
  context: CheckContext,
  logKeys: ReadonlySet<string>
): VerifyFinding[] {
  const subject: VerifyFindingSubject = { checkpointNo: checkpoint.checkpointNo }
  const publicKey = context.databaseKeys.get(checkpoint.keyId)

  if (!publicKey) return [createFinding("checkpoint_key_missing", subject)]

  if (
    !checkpoint.body ||
    !verifyCheckpointSignature(checkpoint.body, publicKey, checkpoint.signature)
  ) {
    return [createFinding("checkpoint_signature_invalid", subject)]
  }

  const findings: VerifyFinding[] = []

  if (logKeys.size > 0 && !logKeys.has(checkpoint.keyId)) {
    findings.push(createFinding("checkpoint_key_untrusted", subject))
  }

  const mismatch = compareWithChain(checkpoint.body, context.evidence)

  if (mismatch) findings.push(createFinding(mismatch, subject))

  return findings
}

function compareWithChain(
  body: CheckpointBody,
  evidence: CheckpointEvidence
): VerifyFindingCode | null {
  const { audit } = body.streams
  const head = evidence.heads.get(audit.seal_no)

  if (evidence.instance !== null && body.instance !== evidence.instance) {
    return "checkpoint_instance_mismatch"
  }

  if (!head) return "checkpoint_seal_absent"

  if (
    head.epoch !== audit.epoch ||
    head.lastSeq !== audit.last_seq ||
    head.chainHash !== audit.chain_hash
  ) {
    return "checkpoint_seal_mismatch"
  }

  if (head.cumulativeRowCount !== audit.row_count) return "checkpoint_row_count_mismatch"

  return null
}
