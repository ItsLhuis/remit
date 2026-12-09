import { createHash } from "node:crypto"

import { z } from "zod"

import { canonicalizeJson, encodeInteger, encodeText } from "./encoding"

const SIGNING_DOMAIN_TAG = "remit-evidence-signature"

const SIGNING_FORMAT_VERSION = "1"

const CHECKPOINT_FORMAT = "remit-checkpoint-v1"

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
// `audit` stream exists.
const checkpointBodySchema = z.strictObject({
  format: z.literal(CHECKPOINT_FORMAT),
  instance: sha256HexSchema,
  streams: z.strictObject({ audit: auditStreamHeadSchema }),
  created_at: decimalSchema,
  key_id: sha256HexSchema
})

export type CheckpointBody = z.infer<typeof checkpointBodySchema>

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
