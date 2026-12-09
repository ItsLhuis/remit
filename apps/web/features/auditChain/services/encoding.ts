// The canonical byte form of an audit row, the input of its hash (`chain.ts`). Every field is one
// item: a type byte, a 4-byte big-endian length and the payload. The type byte keeps SQL NULL, an
// empty string, an empty array and JSON `null` apart; the length prefix keeps one field from
// running into the next. A version's field list never changes once rows are sealed under it: a new
// column is a new version that lists it, and the rows sealed earlier keep verifying under theirs.

const ROW_DOMAIN_TAG = "remit-audit-row"

const ITEM_TYPE = {
  null: 0x00,
  text: 0x01,
  integer: 0x02,
  textArray: 0x03,
  json: 0x04,
  bytes: 0x05
} as const

const CANONICAL_INTEGER = /^(?:0|-?[1-9]\d*)$/

const NULL_ITEM = Buffer.from([ITEM_TYPE.null, 0, 0, 0, 0])

export type AuditRowEncodingVersion = 1

export const CURRENT_AUDIT_ROW_ENCODING_VERSION: AuditRowEncodingVersion = 1

// One `audit_logs` row as the sealer reads it from SQL, with the fields of every encoding version.
// `seq`, `txId` and `createdAtMicros` are decimal strings: `seq` and the `xid8` can pass a safe
// integer, and the time is integer microseconds since the epoch, UTC, because a JS `Date` would
// drop the microseconds Postgres stores. `metadataJson` is the jsonb column's text, or null for
// SQL NULL, so a stored JSON `null` stays distinct from no metadata at all.
export type AuditRowInput = {
  seq: string
  txId: string
  createdAtMicros: string
  event: string
  actorType: string
  actorId: string | null
  onBehalfOfType: string | null
  onBehalfOfId: string | null
  sessionId: string | null
  authMethod: string | null
  actorRoles: readonly (string | null)[] | null
  entityId: string | null
  correlationId: string | null
  targetEntityType: string | null
  targetEntityId: string | null
  metadataJson: string | null
  ipAddress: string | null
  userAgent: string | null
}

type AuditRowField = {
  column: string
  encode: (row: AuditRowInput) => Buffer
}

const AUDIT_ROW_V1_FIELDS: readonly AuditRowField[] = [
  { column: "seq", encode: (row) => encodeInteger(row.seq) },
  { column: "tx_id", encode: (row) => encodeInteger(row.txId) },
  { column: "created_at", encode: (row) => encodeInteger(row.createdAtMicros) },
  { column: "event", encode: (row) => encodeText(row.event) },
  { column: "actor_type", encode: (row) => encodeText(row.actorType) },
  { column: "actor_id", encode: (row) => encodeText(row.actorId) },
  { column: "on_behalf_of_type", encode: (row) => encodeText(row.onBehalfOfType) },
  { column: "on_behalf_of_id", encode: (row) => encodeText(row.onBehalfOfId) },
  { column: "session_id", encode: (row) => encodeText(row.sessionId) },
  { column: "auth_method", encode: (row) => encodeText(row.authMethod) },
  { column: "actor_roles", encode: (row) => encodeTextArray(row.actorRoles) },
  { column: "entity_id", encode: (row) => encodeText(row.entityId) },
  { column: "correlation_id", encode: (row) => encodeText(row.correlationId) },
  { column: "target_entity_type", encode: (row) => encodeText(row.targetEntityType) },
  { column: "target_entity_id", encode: (row) => encodeText(row.targetEntityId) },
  { column: "metadata", encode: (row) => encodeJsonText(row.metadataJson) },
  { column: "ip_address", encode: (row) => encodeText(row.ipAddress) },
  { column: "user_agent", encode: (row) => encodeText(row.userAgent) }
]

const AUDIT_ROW_FIELDS_BY_VERSION: Record<AuditRowEncodingVersion, readonly AuditRowField[]> = {
  1: AUDIT_ROW_V1_FIELDS
}

export const AUDIT_ROW_ENCODED_COLUMNS: Record<AuditRowEncodingVersion, readonly string[]> = {
  1: AUDIT_ROW_V1_FIELDS.map((field) => field.column)
}

// The `audit_logs` columns the current version deliberately leaves out of the hash. Listing one
// here is a decision that the column is not evidence.
export const AUDIT_ROW_EXCLUDED_COLUMNS: readonly string[] = []

export class AuditEncodingError extends Error {
  constructor(problem: string) {
    super(`Audit encoding refused a value that ${problem}`)
    this.name = "AuditEncodingError"
  }
}

export function encodeAuditRow(row: AuditRowInput, version: AuditRowEncodingVersion): Buffer {
  return Buffer.concat([
    encodeText(ROW_DOMAIN_TAG),
    encodeInteger(String(version)),
    ...AUDIT_ROW_FIELDS_BY_VERSION[version].map((field) => field.encode(row))
  ])
}

export function encodeText(value: string | null): Buffer {
  if (value === null) return NULL_ITEM

  return frame(ITEM_TYPE.text, toUtf8(value))
}

// A decimal string, refused unless it is the one canonical spelling of its integer, so "07" and
// "7" can never stand for the same value in two hashes.
export function encodeInteger(value: string | null): Buffer {
  if (value === null) return NULL_ITEM

  if (!CANONICAL_INTEGER.test(value)) {
    throw new AuditEncodingError("is not a canonical decimal integer")
  }

  return frame(ITEM_TYPE.integer, Buffer.from(value, "ascii"))
}

export function encodeTextArray(value: readonly (string | null)[] | null): Buffer {
  if (value === null) return NULL_ITEM

  return frame(ITEM_TYPE.textArray, Buffer.concat(value.map((item) => encodeText(item))))
}

export function encodeBytes(value: Uint8Array): Buffer {
  return frame(ITEM_TYPE.bytes, value)
}

// The jsonb text form is not a published stable format, so the value is parsed and re-serialized
// under JCS rather than hashed as Postgres printed it. jsonb keeps a number as it was written, and
// `1`, `1.0` and `1e0` all parse to the same value, so a number whose text is not the canonical
// spelling of a safe integer is refused rather than hashed: otherwise a sealed `1` rewritten as
// `1.0` would still verify. `apps/web/lib/audit/metadata.ts` stores only safe integers, which
// jsonb prints in that spelling.
function encodeJsonText(value: string | null): Buffer {
  if (value === null) return NULL_ITEM

  let parsed: unknown

  try {
    parsed = JSON.parse(value, markNonCanonicalNumber)
  } catch {
    throw new AuditEncodingError("is not JSON")
  }

  if (parsed instanceof NonCanonicalNumber) {
    // The first path segment is the empty key `JSON.parse` gives the root.
    const path = JSON.stringify(parsed.path.slice(1))

    throw new AuditEncodingError(`spells a number non-canonically at ${path}`)
  }

  return frame(ITEM_TYPE.json, toUtf8(canonicalizeJson(parsed)))
}

// RFC 8785 (JCS) for the values audit metadata may hold (`apps/web/lib/audit/metadata.ts`): object
// keys sorted by UTF-16 code units, which is what `<` compares, and strings and integers serialized
// as ECMAScript's `JSON.stringify` does, which is the serialization JCS adopts. Any number that is
// not a safe integer is refused rather than given JCS's number form, because no audit writer can
// store one.
export function canonicalizeJson(value: unknown): string {
  if (value === null) return "null"

  if (typeof value === "boolean") return value ? "true" : "false"

  if (typeof value === "string") return serializeString(value)

  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new AuditEncodingError("is not a safe integer")

    return JSON.stringify(value)
  }

  if (Array.isArray(value)) {
    return `[${value.map((item: unknown) => canonicalizeJson(item)).join(",")}]`
  }

  if (!isPlainObject(value)) throw new AuditEncodingError("is not a JSON value")

  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new AuditEncodingError("has a symbol key")
  }

  const members = Object.keys(value)
    .sort((left, right) => (left < right ? -1 : 1))
    .map((key) => `${serializeString(key)}:${canonicalizeJson(value[key])}`)

  return `{${members.join(",")}}`
}

function serializeString(value: string): string {
  assertWellFormed(value)

  return JSON.stringify(value)
}

// UTF-8 replaces a lone surrogate with U+FFFD, so two different strings would share one encoding.
// Postgres cannot store one either; meeting one means the input did not come from the table.
function toUtf8(value: string): Buffer {
  assertWellFormed(value)

  return Buffer.from(value, "utf8")
}

class NonCanonicalNumber {
  constructor(readonly path: readonly string[]) {}
}

// A `JSON.parse` reviver, which runs leaves first and sees each number's source text. A refused
// number comes back as a marker, and every enclosing value hands the marker up with its own key
// prepended, so the root receives the whole path.
function markNonCanonicalNumber(
  key: string,
  value: unknown,
  context?: { source?: string }
): unknown {
  if (typeof value === "number") {
    const source = context?.source ?? ""

    if (CANONICAL_INTEGER.test(source) && Number.isSafeInteger(value)) return value

    return new NonCanonicalNumber([key])
  }

  if (typeof value !== "object" || value === null) return value

  const children: unknown[] = Object.values(value)
  const marker = children.find((child) => child instanceof NonCanonicalNumber)

  if (!(marker instanceof NonCanonicalNumber)) return value

  return new NonCanonicalNumber([key, ...marker.path])
}

function assertWellFormed(value: string): void {
  if (!value.isWellFormed()) throw new AuditEncodingError("holds a lone surrogate")
}

function frame(type: number, payload: Uint8Array): Buffer {
  const header = Buffer.alloc(5)

  header.writeUInt8(type, 0)
  header.writeUInt32BE(payload.length, 1)

  return Buffer.concat([header, payload])
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false

  const prototype: unknown = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}
