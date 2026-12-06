import { logger } from "@/lib/logger"

import { database } from "@/database"
import { auditLogs } from "@/database/schema"

import { type AuditEventName } from "./events"
import { buildAuditRow, type AuditEntryInput } from "./row"
import { recordAuditWriteFailure } from "./writeFailures"

// Narrowed to the one method used, so a transaction satisfies it as well as the database.
export type AuditExecutor = Pick<typeof database, "insert">

// Throws when the row cannot be built or inserted. Given the transaction that holds the business
// write, an entry that fails rolls that write back with it: the change and its record commit
// together or not at all.
export async function writeAuditEntry<TEvent extends AuditEventName>(
  executor: AuditExecutor,
  event: TEvent,
  input: AuditEntryInput<TEvent>
): Promise<void> {
  const row = buildAuditRow(event, input)

  await executor.insert(auditLogs).values(row)
}

// For a writer with no transaction to join, where failing would cost more than the entry: a sign-in
// stage, a rate-limit refusal, a write that has already committed. The failure is swallowed, and
// the log line and `remit_audit_write_failures_total` are what is left to show that an entry is
// missing.
export async function writeAuditEntryBestEffort<TEvent extends AuditEventName>(
  event: TEvent,
  input: AuditEntryInput<TEvent>
): Promise<void> {
  try {
    await writeAuditEntry(database, event, input)
  } catch (error) {
    logger.error(
      { action: "writeAuditEntryBestEffort", event, err: error },
      "Audit log insert failed"
    )

    await recordAuditWriteFailure()
  }
}
