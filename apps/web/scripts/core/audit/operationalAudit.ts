import { type AuditActor } from "@/lib/audit/actor"
import { type AuditEventName } from "@/lib/audit/events"
import { buildAuditRow, type AuditEntryInput, type AuditTarget } from "@/lib/audit/row"

type Database = typeof import("@/database").database
type Schema = typeof import("@/database/schema")

const INSTANCE_TARGET: AuditTarget = { type: "instance", id: null }

// Who runs an operational step: a `remit:*` command run from a shell on the host, or the worker's
// own schedule. Decided by the entry point that starts the run, never by a request.
export type OperationalAuditActor = Extract<AuditActor, { type: "host_cli" | "system" }>

export type WriteOperationalAuditInput<TEvent extends AuditEventName> = {
  // Narrowed to the one method used, so a transaction satisfies it and an operational entry can be
  // written inside the same transaction as the writes it records.
  database: Pick<Database, "insert">
  schema: Schema
  event: TEvent
  // Targets the instance unless it names another target.
  entry: AuditEntryInput<TEvent> & { actor: OperationalAuditActor }
}

// Builds the row with `buildAuditRow` (`lib/audit/row.ts`) rather than calling `writeAuditEntry`:
// a command imports the database module only once its environment is loaded
// (`scripts/core/cli/bootstrap.ts`), and `lib/audit/writeAuditEntry.ts` imports `@/database`, which
// validates the environment as it loads.
export async function writeOperationalAudit<TEvent extends AuditEventName>(
  input: WriteOperationalAuditInput<TEvent>
): Promise<void> {
  await input.database
    .insert(input.schema.auditLogs)
    .values(buildAuditRow(input.event, { target: INSTANCE_TARGET, ...input.entry }))
}
