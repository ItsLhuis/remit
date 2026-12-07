import { eq } from "drizzle-orm"

import { expect, test } from "vitest"

import { auditLogs } from "@/database/schema"

import { database } from "@/tests/integration/database"

import { writeAuditEntry } from "../index"

// The `audit_logs_no_update` and `audit_logs_no_delete` triggers from `0001_insert_only_guards.sql`.
// Nothing in `database/schema/auditLogs.ts` can declare them, so this suite is what notices a
// migration history without them.
async function makeAuditEntry(): Promise<number> {
  await writeAuditEntry(database, "settings.mcp.updated", {
    actor: { type: "system", name: "probe", onBehalfOfUserId: null, authMethod: "none" },
    metadata: { enabled: true }
  })

  const [entry] = await database
    .select({ seq: auditLogs.seq })
    .from(auditLogs)
    .where(eq(auditLogs.event, "settings.mcp.updated"))

  if (!entry) throw new Error("makeAuditEntry: insert failed")

  return entry.seq
}

// Drizzle wraps a driver failure and puts the SQL in `message`, so the trigger's own RAISE text
// survives one level down on `cause`. Walking the whole chain keeps the assertions working whichever
// layer surfaces it.
function describeError(error: unknown): string {
  const messages: string[] = []

  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    messages.push(current.message)
  }

  return messages.join(" | ")
}

async function captureRejection(operation: Promise<unknown>): Promise<string> {
  try {
    await operation
  } catch (error) {
    return describeError(error)
  }

  throw new Error("Expected the statement to be rejected by the guard")
}

test("stores an audit entry when it is inserted", async () => {
  const entrySeq = await makeAuditEntry()

  const [row] = await database
    .select({ metadata: auditLogs.metadata })
    .from(auditLogs)
    .where(eq(auditLogs.seq, entrySeq))

  expect(row?.metadata).toEqual({ enabled: true })
})

test("rejects the statement when an audit entry is updated", async () => {
  const entrySeq = await makeAuditEntry()

  const failure = await captureRejection(
    database.update(auditLogs).set({ event: "probe.rewritten" }).where(eq(auditLogs.seq, entrySeq))
  )

  expect(failure).toMatch(/audit_logs is insert-only: UPDATE operations are not permitted/)
})

test("rejects the statement when an audit entry is deleted", async () => {
  const entrySeq = await makeAuditEntry()

  const failure = await captureRejection(
    database.delete(auditLogs).where(eq(auditLogs.seq, entrySeq))
  )

  expect(failure).toMatch(/audit_logs is insert-only: DELETE operations are not permitted/)
})
