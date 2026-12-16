import { createHash, createPublicKey, verify } from "node:crypto"

import { z } from "zod"

import { canonicalizeJson, encodeInteger, encodeText } from "./encoding"

const SIGNING_DOMAIN_TAG = "remit-evidence-signature"

const SIGNING_FORMAT_VERSION = "1"

const CHECKPOINT_FORMAT = "remit-checkpoint-v1"

const KEY_RESET_FORMAT = "remit-key-reset-v1"

const ED25519_PUBLIC_KEY_BYTES = 32

// A checkpoint is due 15 minutes or 5,000 sealed rows after the last one, whichever comes first,
// and only once a seal exists that the last one does not cover, so an idle instance takes none.
const CHECKPOINT_INTERVAL_MICROS = 15n * 60n * 1_000_000n

const CHECKPOINT_ROW_THRESHOLD = 5_000n

// Integers are decimal strings, so a `seq` or a count past a safe integer survives JSON, and times
// are integer microseconds since the epoch, UTC, as in `encoding.ts`.
const decimalSchema = z.string().regex(/^(?:0|[1-9]\d*)$/)

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/)

const auditStreamHeadSchema = z.strictObject({
  epoch: decimalSchema,
  seal_no: decimalSchema,
  last_seq: decimalSchema.nullable(),
  chain_hash: sha256HexSchema,
  row_count: decimalSchema
})

// `instance` is the audit chain's genesis hash, the only identity an instance has. `streams` maps
// each evidence stream to its head, so one checkpoint signs every stream with one key; only the
// `audit` stream exists. `endorses`, present only on the checkpoint `remit:audit rotate-key` takes,
// names the key that signs after this one: the old key's signature over it is the endorsement, so
// it lives in the signed body rather than on a line of its own. Every other checkpoint leaves it
// out, so its body and signature are unchanged by the field.
const checkpointBodySchema = z.strictObject({
  format: z.literal(CHECKPOINT_FORMAT),
  instance: sha256HexSchema,
  streams: z.strictObject({ audit: auditStreamHeadSchema }),
  created_at: decimalSchema,
  key_id: sha256HexSchema,
  endorses: sha256HexSchema.optional()
})

// What a `key_reset` line signs: the key it introduces, with the chain it belongs to (null before
// the first seal names one) and when.
const keyResetBodySchema = z.strictObject({
  format: z.literal(KEY_RESET_FORMAT),
  instance: sha256HexSchema.nullable(),
  key_id: sha256HexSchema,
  created_at: decimalSchema
})

export type CheckpointBody = z.infer<typeof checkpointBodySchema>

type AuditStreamHead = z.infer<typeof auditStreamHeadSchema>

// Ed25519: a 32-byte public key and a 64-byte signature, both base64.
const publicKeySchema = z.string().regex(/^[A-Za-z0-9+/]{43}=$/)

const signatureSchema = z.string().regex(/^[A-Za-z0-9+/]{86}==$/)

const anchorLinkSchema = sha256HexSchema.nullable()

// The body of a `fork` or `key_reset` line is whatever object the command that appends it signs.
const anchorLineSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("checkpoint"),
    prev: anchorLinkSchema,
    body: checkpointBodySchema,
    public_key: publicKeySchema,
    signature: signatureSchema
  }),
  z.strictObject({
    kind: z.enum(["fork", "key_reset"]),
    prev: anchorLinkSchema,
    body: z.record(z.string(), z.unknown()),
    public_key: publicKeySchema,
    signature: signatureSchema
  })
])

export type AnchorLine = z.infer<typeof anchorLineSchema>

export type AnchorLineKind = AnchorLine["kind"]

type WithoutPrev<Line> = Line extends unknown ? Omit<Line, "prev"> : never

export type AnchorEntry = WithoutPrev<AnchorLine>

export type AnchorLogCheck =
  { intact: true; lines: AnchorLine[] } | { intact: false; brokenAt: number }

// Whatever holds the private key: it hands over the raw 32-byte Ed25519 public key and signs, and
// the key itself never reaches this module (`lib/auditChain/signingKey.ts`).
export type CheckpointSigner = {
  publicKey: Buffer
  sign: (message: Buffer) => Buffer
}

export type CheckpointContent = {
  instance: string
  audit: AuditStreamHead
  createdAtMicros: string
  endorsesKeyId?: string
}

export type KeyResetContent = {
  instance: string | null
  createdAtMicros: string
}

// `publicKey` and `signature` are base64, as the anchor line and the database carry them.
export type SignedCheckpoint = {
  body: CheckpointBody
  keyId: string
  publicKey: string
  signature: string
  entry: AnchorEntry
}

// `rowsSinceLastCheckpoint` counts the rows of the seals after the last checkpoint's; with no
// checkpoint yet, every seal is new.
export type CheckpointSchedule = {
  lastCheckpoint: { sealNo: string; createdAtMicros: string } | null
  headSealNo: string
  rowsSinceLastCheckpoint: string
  nowMicros: string
}

export function isCheckpointDue(schedule: CheckpointSchedule): boolean {
  const { lastCheckpoint } = schedule

  if (!lastCheckpoint) return true
  if (BigInt(schedule.headSealNo) <= BigInt(lastCheckpoint.sealNo)) return false

  return (
    BigInt(schedule.rowsSinceLastCheckpoint) >= CHECKPOINT_ROW_THRESHOLD ||
    BigInt(schedule.nowMicros) - BigInt(lastCheckpoint.createdAtMicros) >=
      CHECKPOINT_INTERVAL_MICROS
  )
}

// The key's identity is the SHA-256 of its raw public key, so whoever holds the public key can
// check the id a checkpoint names without asking the instance.
export function computeKeyId(publicKey: Uint8Array): string {
  if (publicKey.length !== ED25519_PUBLIC_KEY_BYTES) {
    throw new RangeError("An Ed25519 public key must be 32 bytes")
  }

  return createHash("sha256").update(publicKey).digest("hex")
}

export function signCheckpoint(
  content: CheckpointContent,
  signer: CheckpointSigner
): SignedCheckpoint {
  const keyId = computeKeyId(signer.publicKey)
  const body = checkpointBodySchema.parse({
    format: CHECKPOINT_FORMAT,
    instance: content.instance,
    streams: { audit: content.audit },
    created_at: content.createdAtMicros,
    key_id: keyId,
    ...(content.endorsesKeyId === undefined ? {} : { endorses: content.endorsesKeyId })
  })
  const publicKey = signer.publicKey.toString("base64")
  const signature = signer.sign(encodeSigningInput("checkpoint", body)).toString("base64")

  return {
    body,
    keyId,
    publicKey,
    signature,
    entry: { kind: "checkpoint", body, public_key: publicKey, signature }
  }
}

// The `key_reset` line `remit:audit rotate-key --lost` appends, signed by the key it introduces:
// the lost key cannot sign for its successor.
export function signKeyReset(content: KeyResetContent, signer: CheckpointSigner): AnchorEntry {
  const body = keyResetBodySchema.parse({
    format: KEY_RESET_FORMAT,
    instance: content.instance,
    key_id: computeKeyId(signer.publicKey),
    created_at: content.createdAtMicros
  })

  return {
    kind: "key_reset",
    body,
    public_key: signer.publicKey.toString("base64"),
    signature: signer.sign(encodeSigningInput("key_reset", body)).toString("base64")
  }
}

// Whether `signature` (base64) is the Ed25519 signature of the checkpoint body under `publicKey`
// (base64, raw 32 bytes), and that key is the one the body names. It needs no secret: the public
// key is in `audit_signing_keys` and on every anchor line. A body naming another key fails even
// when the signature checks out, so a checkpoint cannot claim to come from a key that never signed
// it.
export function verifyCheckpointSignature(
  body: CheckpointBody,
  publicKey: string,
  signature: string
): boolean {
  const rawPublicKey = Buffer.from(publicKey, "base64")

  if (rawPublicKey.length !== ED25519_PUBLIC_KEY_BYTES) return false
  if (computeKeyId(rawPublicKey) !== body.key_id) return false

  return verifyEd25519(encodeSigningInput("checkpoint", body), rawPublicKey, signature)
}

// Whether a `fork` or `key_reset` line's signature holds under the public key the line carries.
// Holding proves only who signed it: whether that key may sign one is the verifier's decision
// (`services/verifyAnchors.ts`), never the line's own.
export function verifyAnchorStatementSignature(
  kind: Exclude<AnchorLineKind, "checkpoint">,
  body: Readonly<Record<string, unknown>>,
  publicKey: string,
  signature: string
): boolean {
  const rawPublicKey = Buffer.from(publicKey, "base64")

  if (rawPublicKey.length !== ED25519_PUBLIC_KEY_BYTES) return false

  try {
    return verifyEd25519(encodeSigningInput(kind, body), rawPublicKey, signature)
  } catch {
    // A body JCS cannot serialize, such as one holding a fraction, was never signed by Remit.
    return false
  }
}

// A stored checkpoint read back as the body its signature covers, or null when the stored values
// fall outside the format, which no writer produces.
export function parseCheckpointBody(value: unknown): CheckpointBody | null {
  const parsed = checkpointBodySchema.safeParse(value)

  return parsed.success ? parsed.data : null
}

export function canonicalizeCheckpointBody(body: CheckpointBody): string {
  return canonicalizeJson(checkpointBodySchema.parse(body))
}

// What a key signs for one line kind: the kind is bound in, so a checkpoint's signature can never
// be replayed as a fork's.
export function encodeSigningInput(
  kind: AnchorLineKind,
  body: Readonly<Record<string, unknown>>
): Buffer {
  return Buffer.concat([
    encodeText(SIGNING_DOMAIN_TAG),
    encodeInteger(SIGNING_FORMAT_VERSION),
    encodeText(kind),
    encodeText(canonicalizeJson(kind === "checkpoint" ? checkpointBodySchema.parse(body) : body))
  ])
}

// One JSONL line of the anchor log, without its newline, naming the SHA-256 of the line before it
// (null for the first). The hash covers the previous line's exact text, so editing, removing or
// reordering any line but the last breaks the link of the line after it.
export function buildAnchorLine(entry: AnchorEntry, previousLine: string | null): string {
  const line = anchorLineSchema.parse({
    ...entry,
    prev: previousLine === null ? null : hashAnchorLine(previousLine)
  })

  return canonicalizeJson(line)
}

export function hashAnchorLine(line: string): string {
  return createHash("sha256").update(line, "utf8").digest("hex")
}

// The index of the first line that does not parse or does not name its predecessor; the first
// line must name none, so a log missing its head is broken at 0.
export function checkAnchorLog(lineTexts: readonly string[]): AnchorLogCheck {
  const lines: AnchorLine[] = []
  let expectedPrev: string | null = null

  for (const [index, text] of lineTexts.entries()) {
    const line = parseAnchorLine(text)

    if (line?.prev !== expectedPrev) return { intact: false, brokenAt: index }

    lines.push(line)
    expectedPrev = hashAnchorLine(text)
  }

  return { intact: true, lines }
}

function verifyEd25519(message: Buffer, rawPublicKey: Buffer, signature: string): boolean {
  const key = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: rawPublicKey.toString("base64url") },
    format: "jwk"
  })

  return verify(null, message, key, Buffer.from(signature, "base64"))
}

function parseAnchorLine(text: string): AnchorLine | null {
  let value: unknown

  try {
    value = JSON.parse(text)
  } catch {
    return null
  }

  const parsed = anchorLineSchema.safeParse(value)

  return parsed.success ? parsed.data : null
}
