import { type AuditMetadataObject, type AuditMetadataValue } from "@/lib/audit"

// The only tool argument that carries free text. `__tests__/tools.test.ts` walks every tool's input
// schema and fails when a string argument that is not an id, a day or an enum appears under any
// other name, so a new free-text argument cannot reach the audit trail by being overlooked here.
export const FREE_TEXT_TOOL_ARGUMENTS = ["search"] as const

// What an audit entry records about a tool call's arguments. `audit_logs` is insert-only and
// survives a client's erasure, which promises to leave "no personal detail" behind, so a search the
// assistant typed — usually a client's name — is recorded only as having been made. Everything else
// a tool accepts is an id, a day, a flag, a page or an enum value, none of which is what the
// assistant read.
export function toAuditArguments(input: Readonly<Record<string, unknown>>): AuditMetadataObject {
  const recorded: Record<string, AuditMetadataValue> = {}

  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue

    if (isFreeTextArgument(key)) {
      recorded.searched = true

      continue
    }

    if (isRecordableArgument(value)) recorded[key] = value
  }

  return recorded
}

// Every argument a tool takes is one of these alone or in a list (`tools.ts`), so nothing a tool
// accepts is left out; anything else could not be stored as audit metadata.
function isRecordableArgument(value: unknown): value is AuditMetadataValue {
  if (Array.isArray(value)) return value.every(isScalarArgument)

  return isScalarArgument(value)
}

function isScalarArgument(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
}

function isFreeTextArgument(key: string): boolean {
  return (FREE_TEXT_TOOL_ARGUMENTS as readonly string[]).includes(key)
}
