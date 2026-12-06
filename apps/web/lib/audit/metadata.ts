export type AuditMetadataValue =
  | string
  | number
  | boolean
  | null
  | readonly AuditMetadataValue[]
  | { readonly [key: string]: AuditMetadataValue }

export type AuditMetadataObject = { readonly [key: string]: AuditMetadataValue }

export class AuditMetadataError extends Error {
  constructor(path: string, problem: string) {
    super(`Audit metadata at "${path}" ${problem}`)
    this.name = "AuditMetadataError"
  }
}

// The one gate every audit row's metadata passes, the raw postgres.js path included, because rows
// are hashed under a canonical JSON encoding that must reproduce exactly what jsonb stored: a float
// can round differently between the two, an unsafe integer loses digits, and a `Date`, a `Map`, a
// class instance or `undefined` turns into something else, or into nothing, on the way in. The
// error names the path and never the value, which may be the very detail the refusal protects.
export function parseAuditMetadata(value: unknown): AuditMetadataObject | null {
  if (value === null || value === undefined) return null

  if (!isPlainObject(value)) throw new AuditMetadataError("", "is not a plain object")

  assertMetadataValue(value, "")

  return value as AuditMetadataObject
}

function assertMetadataValue(value: unknown, path: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return

  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new AuditMetadataError(path, "is not a safe integer")

    return
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => assertMetadataValue(item, `${path}[${index}]`))

    return
  }

  if (!isPlainObject(value)) throw new AuditMetadataError(path, "is not a plain value")

  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new AuditMetadataError(path, "has a symbol key")
  }

  for (const [key, item] of Object.entries(value)) {
    assertMetadataValue(item, path ? `${path}.${key}` : key)
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false

  const prototype: unknown = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}
