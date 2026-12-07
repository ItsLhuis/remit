import { beforeEach, describe, expect, test, vi } from "vitest"

import { attachments, auditLogs, uploads } from "@/database/schema"

import { makeAttachment, makeClient, makeSettings, makeUpload, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

const mocks = vi.hoisted(() => ({
  auditInsertFailure: vi.fn(),
  deleteDocumentObject: vi.fn(),
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  revalidatePath: vi.fn(),
  verifyUploadedObject: vi.fn()
}))

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: mocks.getSession
    }
  }
}))

vi.mock("@/lib/auth/session", () => ({
  getCurrentRole: mocks.getCurrentRole
}))

// The real writer, with a hook that can make one insert fail, so a test can show a write and its
// entry commit together or not at all.
vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>()

  return {
    ...actual,
    writeAuditEntry: async (...args: Parameters<typeof actual.writeAuditEntry>) => {
      mocks.auditInsertFailure()

      await actual.writeAuditEntry(...args)
    }
  }
})

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

vi.mock("@/lib/storage/s3", () => ({
  deleteDocumentObject: mocks.deleteDocumentObject
}))

vi.mock("@/lib/storage/verifyUploadedObject", () => ({
  verifyUploadedObject: mocks.verifyUploadedObject
}))

const ownerId = "00000000-0000-4000-8000-0000000a0101"
const ownerSessionId = "session-attachmentMutations-owner"

const principal = {
  actorType: "user",
  actorId: ownerId,
  sessionId: ownerSessionId,
  actorRoles: ["owner"]
}

describe("attachment audit entries", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({ session: { id: ownerSessionId }, user: { id: ownerId } })
    mocks.getCurrentRole.mockResolvedValue("owner")
    mocks.verifyUploadedObject.mockResolvedValue({
      sizeBytes: 2048,
      checksumSha256: "d".repeat(64)
    })

    await makeSettings()
    await makeUser({ id: ownerId, email: "owner-attachment-audit@example.com" })
  })

  test("records an added file by its id, type and size, never its name", async () => {
    const { addAttachment } = await import("../mutations")

    const client = await makeClient()

    const result = await addAttachment({
      parentType: "client",
      parentId: client.id,
      objectKey: `attachments/${crypto.randomUUID()}.pdf`,
      filename: "Ada Lovelace medical report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048
    })

    if ("error" in result) throw new Error(result.error)

    const [entry] = await database.select().from(auditLogs)

    expect(entry).toMatchObject({
      event: "attachment.added",
      ...principal,
      targetEntityType: "client",
      targetEntityId: client.id,
      metadata: { attachmentId: result.data.id, mimeType: "application/pdf", sizeBytes: 2048 }
    })
    expect(JSON.stringify(entry?.metadata)).not.toContain("Lovelace")
  })

  test("records a removed file by its type and size, never its name", async () => {
    const { removeAttachment } = await import("../mutations")

    const client = await makeClient()
    const upload = await makeUpload({
      bucket: "documents",
      filename: "Ada Lovelace contract.pdf",
      mimeType: "application/pdf",
      sizeBytes: 4096
    })
    const attachment = await makeAttachment({ clientId: client.id, uploadId: upload.id })

    await removeAttachment({ id: attachment.id })

    const [entry] = await database.select().from(auditLogs)

    expect(entry).toMatchObject({
      event: "attachment.removed",
      ...principal,
      targetEntityType: "attachment",
      targetEntityId: attachment.id,
      metadata: { mimeType: "application/pdf", sizeBytes: 4096 }
    })
    expect(JSON.stringify(entry?.metadata)).not.toContain("Lovelace")
  })

  test("attaches nothing when the entry of the attachment cannot be written", async () => {
    const { addAttachment } = await import("../mutations")

    const client = await makeClient()

    mocks.auditInsertFailure.mockImplementationOnce(() => {
      throw new Error("audit insert refused")
    })

    const result = await addAttachment({
      parentType: "client",
      parentId: client.id,
      objectKey: `attachments/${crypto.randomUUID()}.pdf`,
      filename: "nda.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048
    })

    expect(result).toEqual({ error: expect.any(String) })
    expect(await database.select().from(attachments)).toHaveLength(0)
    expect(await database.select().from(uploads)).toHaveLength(0)
  })
})
