import { beforeEach, expect, test, vi } from "vitest"

import { auditLogs } from "@/database/schema"

import { makeDataExport, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getExportObjectStream: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn()
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: mocks.getSession } }
}))

vi.mock("@/lib/auth/session", () => ({
  getCurrentRole: mocks.getCurrentRole
}))

vi.mock("@/lib/storage/s3", () => ({
  getExportObjectStream: mocks.getExportObjectStream
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-0000000006c1"
const ownerSessionId = "session-dataExports-owner"

beforeEach(async () => {
  vi.clearAllMocks()

  await makeUser({ id: ownerId, email: "owner-export-route@example.com", name: "Ada Owner" })

  mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
  mocks.getSession.mockResolvedValue({
    session: { id: ownerSessionId },
    user: { id: ownerId, name: "Ada Owner" }
  })
  mocks.getCurrentRole.mockResolvedValue("owner")
  mocks.getExportObjectStream.mockResolvedValue({
    body: new ReadableStream(),
    contentLength: 2048
  })
})

test("records the download as the signed-in user and their session", async () => {
  const row = await makeDataExport({
    status: "ready",
    storageKey: "exports/key/remit-export.zip",
    filename: "remit-export.zip",
    completedAt: new Date()
  })
  const { GET } = await import("../route")

  const response = await GET(new Request("http://localhost"), {
    params: Promise.resolve({ id: row.id })
  })

  const [entry] = await database.select().from(auditLogs)

  expect(response.status).toBe(200)
  expect(entry).toMatchObject({
    event: "data_export.downloaded",
    actorType: "user",
    actorId: ownerId,
    sessionId: ownerSessionId,
    actorRoles: ["owner"],
    targetEntityType: "data_export",
    targetEntityId: row.id
  })
})
