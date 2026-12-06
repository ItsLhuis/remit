import { expect, test } from "vitest"

import { auditLogs } from "@/database/schema"

import { makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

import { writeAuditEntry } from "../index"

class RollbackProbe extends Error {}

async function readEntries() {
  return database
    .select({
      event: auditLogs.event,
      actorType: auditLogs.actorType,
      actorId: auditLogs.actorId,
      onBehalfOfType: auditLogs.onBehalfOfType,
      onBehalfOfId: auditLogs.onBehalfOfId,
      sessionId: auditLogs.sessionId,
      authMethod: auditLogs.authMethod,
      actorRoles: auditLogs.actorRoles,
      actorUserId: auditLogs.actorUserId,
      targetEntityType: auditLogs.targetEntityType,
      targetEntityId: auditLogs.targetEntityId,
      metadata: auditLogs.metadata
    })
    .from(auditLogs)
}

test("rolls an entry back with the transaction it was written in", async () => {
  const write = database.transaction(async (transaction) => {
    await writeAuditEntry(transaction, "auth.password.changed", {
      actor: { type: "host_cli", command: "remit:reset-password" }
    })

    throw new RollbackProbe("Rolled back the business write")
  })

  await expect(write).rejects.toBeInstanceOf(RollbackProbe)
  expect(await readEntries()).toEqual([])
})

test("commits an entry with the transaction it was written in, with its principal", async () => {
  const user = await makeUser()

  await database.transaction(async (transaction) => {
    await writeAuditEntry(transaction, "client.portal_link.rotated", {
      actor: {
        type: "user",
        userId: user.id,
        sessionId: "session-row-id",
        roles: ["owner"],
        authMethod: null
      },
      target: { type: "client", id: "client-row-id" },
      metadata: { previousState: "live" }
    })
  })

  expect(await readEntries()).toEqual([
    {
      event: "client.portal_link.rotated",
      actorType: "user",
      actorId: user.id,
      onBehalfOfType: null,
      onBehalfOfId: null,
      sessionId: "session-row-id",
      authMethod: null,
      actorRoles: ["owner"],
      actorUserId: user.id,
      targetEntityType: "client",
      targetEntityId: "client-row-id",
      metadata: { previousState: "live" }
    }
  ])
})

test("writes through the database itself when there is no transaction to join", async () => {
  await writeAuditEntry(database, "data_export.completed", {
    actor: {
      type: "system",
      name: "data_export.assemble",
      onBehalfOfUserId: "requester-id",
      authMethod: "none"
    },
    target: { type: "data_export", id: "export-row-id" },
    metadata: {
      exportId: "export-row-id",
      scope: "instance",
      clientId: null,
      sizeBytes: 2048,
      entryCount: 3
    }
  })

  expect(await readEntries()).toEqual([
    expect.objectContaining({
      actorType: "system",
      actorId: "data_export.assemble",
      onBehalfOfType: "user",
      onBehalfOfId: "requester-id",
      authMethod: "none",
      actorUserId: null
    })
  ])
})
