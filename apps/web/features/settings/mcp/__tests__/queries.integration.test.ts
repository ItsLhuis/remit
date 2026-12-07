import { expect, test } from "vitest"

import { buildAuditRow, writeAuditEntry } from "@/lib/audit"
import { insertAuditRowWithDrizzle } from "@/lib/audit/drizzleInsert"

import { auditLogs } from "@/database/schema"

import { makeApiToken, makeSettings, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

import { getMcpSettingsPageData } from "../queries"

const toolCall = {
  tool: "list_clients",
  arguments: {},
  outcome: "returned",
  resultCount: 2
} as const

test("shows a tool call under the token that made it", async () => {
  await makeSettings({ mcpEnabled: true })

  const user = await makeUser()
  const token = await makeApiToken({ createdByUserId: user.id, name: "Desk assistant" })

  await writeAuditEntry(database, "mcp.tool.called", {
    actor: { type: "api_token", tokenId: token.id, createdByUserId: user.id, roles: ["owner"] },
    metadata: toolCall
  })

  const page = await getMcpSettingsPageData()

  expect(page.toolCalls).toEqual([
    expect.objectContaining({
      tool: "list_clients",
      tokenName: "Desk assistant",
      tokenPrefix: token.tokenPrefix,
      outcome: "returned",
      resultCount: 2
    })
  ])
})

// Entries written before the token was the actor name it only in their metadata, and an insert-only
// table keeps them that way: `0015_reshape_audit_logs.sql` copied them as their creator's `user`
// actor. The writer no longer builds that metadata, so the row is built and then given it.
test("shows a tool call recorded before the token was its actor under that token", async () => {
  await makeSettings({ mcpEnabled: true })

  const user = await makeUser()
  const token = await makeApiToken({ createdByUserId: user.id, name: "Desk assistant" })
  const row = buildAuditRow("mcp.tool.called", {
    actor: { type: "user", userId: user.id, sessionId: null, roles: ["owner"], authMethod: null },
    metadata: toolCall
  })

  await insertAuditRowWithDrizzle(database, auditLogs, {
    ...row,
    metadata: { apiTokenId: token.id, ...toolCall }
  })

  const page = await getMcpSettingsPageData()

  expect(page.toolCalls).toEqual([
    expect.objectContaining({ tool: "list_clients", tokenName: "Desk assistant" })
  ])
})
