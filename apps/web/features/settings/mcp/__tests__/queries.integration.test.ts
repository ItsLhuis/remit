import { expect, test } from "vitest"

import { writeAuditEntry } from "@/lib/audit"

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

test("lists a tool call without a token name when its actor matches no token", async () => {
  await makeSettings({ mcpEnabled: true })

  const user = await makeUser()

  for (const tokenId of [crypto.randomUUID(), "not-a-uuid"]) {
    await writeAuditEntry(database, "mcp.tool.called", {
      actor: { type: "api_token", tokenId, createdByUserId: user.id, roles: ["owner"] },
      metadata: toolCall
    })
  }

  const page = await getMcpSettingsPageData()

  expect(page.toolCalls).toEqual([
    expect.objectContaining({ tool: "list_clients", tokenName: null, tokenPrefix: null }),
    expect.objectContaining({ tool: "list_clients", tokenName: null, tokenPrefix: null })
  ])
})
