import { isAmountText } from "@remit/core"

// Readers for Next.js `searchParams`, which arrives as an untyped record whose values may be a
// string, a repeated string array, or absent. Every list query parses through these before its Zod
// schema, so a malformed URL degrades to the default instead of throwing.

export function readStringParam(input: unknown, key: string): string {
  if (input instanceof URLSearchParams) return input.get(key) ?? ""

  if (typeof input !== "object" || input === null) return ""

  const value = (input as Record<string, unknown>)[key]

  if (Array.isArray(value)) {
    const first = value[0]

    return typeof first === "string" ? first : ""
  }

  return typeof value === "string" ? value : ""
}

export function readArrayParam(input: unknown, key: string): string[] {
  const raw = readStringParam(input, key)

  if (!raw) return []

  return raw.split(",").flatMap((value) => {
    const trimmed = value.trim()

    return trimmed ? [trimmed] : []
  })
}

export function readIntParam(input: unknown, key: string, fallback: number): number {
  const parsed = Number.parseInt(readStringParam(input, key), 10)

  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

// The bounds of a filter on an amount, in major units. They stay text, so that a query compares the
// decimals that were typed and not the nearest floats. A bound is known by its place, so an empty
// one still counts: ",600" is at most 600, not at least.
export function readAmountRangeParam(
  input: unknown,
  key: string
): [min: string | null, max: string | null] {
  const [min, max] = readStringParam(input, key).split(",")

  return [readAmount(min), readAmount(max)]
}

export function readDateAt(values: string[], index: number): Date | null {
  const raw = values[index]

  if (raw === undefined || raw === "") return null

  const parsed = Number.parseInt(raw, 10)

  return Number.isFinite(parsed) ? new Date(parsed) : null
}

// The sorting state travels as a JSON array; the caller's Zod schema is what validates the shape, so
// this only has to hand back the feature's own default when the parameter is missing or malformed.
export function readSortParam(input: unknown, fallback: unknown): unknown {
  const raw = readStringParam(input, "sort")

  if (!raw) return fallback

  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

// A number input also accepts ".5" and "1e3", which are not plain decimals.
function readAmount(raw = ""): string | null {
  const typed = raw.trim()

  if (typed === "") return null

  const amount = isAmountText(typed) ? typed : String(Number(typed))

  return isAmountText(amount) ? amount : null
}
