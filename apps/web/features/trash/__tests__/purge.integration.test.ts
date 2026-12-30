import { eq } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { writeAuditEntry } from "@/lib/audit"

import {
  auditLogs,
  clients,
  contracts,
  contractSignatures,
  invoices,
  objectDeletions,
  settings,
  uploads
} from "@/database/schema"

import { DOMAIN_DATA_INVENTORY } from "@/scripts/core/domainData/inventory"
import {
  makeAttachment,
  makeClient,
  makeContract,
  makeContractSignature,
  makeCreditNote,
  makeFrameBlock,
  makeInvoice,
  makeSettings,
  makeTemplate,
  makeUpload,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn(),
  revalidatePath: vi.fn(),
  deleteObject: vi.fn()
}))

vi.mock("@/lib/storage/s3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage/s3")>()),
  storage: { deleteObject: mocks.deleteObject }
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

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

// The clock is injected rather than frozen: `runRetentionPurge` takes `now` as an argument for
// exactly this reason, and `vi.useFakeTimers()` here would stall the postgres driver's own timers
// and hang every query in the file.
const NOW = new Date("2026-06-01T12:00:00.000Z")

// Deleted 40 days before `NOW`: outside a 30-day window, inside a 90-day one.
const OLD = new Date("2026-04-22T12:00:00.000Z")

// Deleted 29 days before `NOW`: inside a 30-day window by one day.
const RECENT = new Date("2026-05-03T12:00:00.000Z")

const ownerId = "00000000-0000-4000-8000-000000000851"
const ownerSessionId = "session-purge-owner"
const ownerEmail = "owner-purge@example.com"

describe("retention purge", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
    mocks.deleteObject.mockResolvedValue(undefined)
  })

  test("destroys nothing on a freshly migrated instance", async () => {
    const { runRetentionPurge } = await import("../purge")

    await makeSettings()
    const client = await makeClient({ deletedAt: OLD })

    const result = await runRetentionPurge({ trashDays: null, financialDays: null }, NOW)
    const [survivor] = await database.select().from(clients).where(eq(clients.id, client.id))

    expect(result.totalRows).toBe(0)
    expect(survivor).toBeDefined()
  })

  test("removes a record outside the window and keeps one inside it", async () => {
    const { runRetentionPurge } = await import("../purge")

    const expired = await makeClient({ deletedAt: OLD })
    const recent = await makeClient({ deletedAt: RECENT })
    const live = await makeClient()

    await runRetentionPurge({ trashDays: 30, financialDays: 3650 }, NOW)

    const remaining = (await database.select({ id: clients.id }).from(clients)).map((row) => row.id)

    expect(remaining).not.toContain(expired.id)
    expect(remaining).toContain(recent.id)
    expect(remaining).toContain(live.id)
  })

  test("applies the financial window to invoices rather than the general one", async () => {
    const { runRetentionPurge } = await import("../purge")

    const invoice = await makeInvoice({ deletedAt: OLD })

    await runRetentionPurge({ trashDays: 30, financialDays: 3650 }, NOW)

    const [survivor] = await database.select().from(invoices).where(eq(invoices.id, invoice.id))

    expect(survivor).toBeDefined()
  })

  test("leaves a signed contract in place rather than cascading into its signature", async () => {
    const { runRetentionPurge } = await import("../purge")

    const signed = await makeContract({ deletedAt: OLD })
    await makeContractSignature({ contractId: signed.id })
    const unsigned = await makeContract({ deletedAt: OLD })

    await runRetentionPurge({ trashDays: 30, financialDays: 30 }, NOW)

    const remaining = (await database.select({ id: contracts.id }).from(contracts)).map(
      (row) => row.id
    )
    const signatures = await database.select().from(contractSignatures)

    expect(remaining).toContain(signed.id)
    expect(remaining).not.toContain(unsigned.id)
    expect(signatures).toHaveLength(1)
  })

  test("keeps every audit entry written before it and adds its own", async () => {
    const { runRetentionPurge } = await import("../purge")

    await writeAuditEntry(database, "auth.login.succeeded", {
      actor: { type: "user", userId: ownerId, sessionId: null, roles: null, authMethod: "password" }
    })
    await makeClient({ deletedAt: OLD })

    await runRetentionPurge({ trashDays: 30, financialDays: 30 }, NOW)

    const entries = await database.select().from(auditLogs)

    expect(entries.map((row) => row.event)).toContain("auth.login.succeeded")
    expect(entries).toContainEqual(
      expect.objectContaining({
        event: "retention.purge.completed",
        actorType: "system",
        actorId: "retention.purge.sweep",
        targetEntityType: "settings"
      })
    )
  })

  test("walks the inventory order so a parent is never deleted before its children", async () => {
    const { getPurgeOrder } = await import("../purge")

    const order = getPurgeOrder().map((entry) => entry.table)
    const inventoryOrder = DOMAIN_DATA_INVENTORY.filter(
      (entry) => entry.trash === "restorable"
    ).map((entry) => entry.table)

    expect(order).toEqual(inventoryOrder)
    expect(order.indexOf("payments")).toBeLessThan(order.indexOf("invoices"))
    expect(order.indexOf("credit_notes")).toBeLessThan(order.indexOf("invoices"))
    expect(order.indexOf("tasks")).toBeLessThan(order.indexOf("projects"))
    expect(order.indexOf("projects")).toBeLessThan(order.indexOf("clients"))
  })

  test("reports what it would remove without writing anything", async () => {
    const { planRetentionPurge } = await import("../purge")

    await makeClient({ deletedAt: OLD })

    const plan = await planRetentionPurge({ trashDays: 30, financialDays: 3650 }, NOW)
    const remaining = await database.select().from(clients)
    const auditRows = await database.select().from(auditLogs)

    expect(plan.entries.find((entry) => entry.table === "clients")?.rows).toBe(1)
    expect(remaining).toHaveLength(1)
    expect(auditRows).toHaveLength(0)
  })

  test("keeps a client whose documents still reference it", async () => {
    const { runRetentionPurge } = await import("../purge")

    const client = await makeClient({ deletedAt: OLD })
    await makeInvoice({ clientId: client.id })

    await runRetentionPurge({ trashDays: 30, financialDays: 3650 }, NOW)

    const [survivor] = await database.select().from(clients).where(eq(clients.id, client.id))

    expect(survivor).toBeDefined()
  })

  test("stores both windows on the settings row", async () => {
    const { saveRetentionPolicy } = await import("../mutations")

    await makeSettings()

    await saveRetentionPolicy({ trashDays: "30", financialDays: "2555" })

    const [row] = await database.select().from(settings)
    const [entry] = await database.select().from(auditLogs)

    expect(row?.retentionTrashDays).toBe(30)
    expect(row?.retentionFinancialDays).toBe(2555)
    expect(entry).toMatchObject({
      event: "settings.retention.updated",
      actorType: "user",
      actorId: ownerId,
      sessionId: ownerSessionId,
      actorRoles: ["owner"],
      metadata: { retentionTrashDays: 30, retentionFinancialDays: 2555 }
    })
  })

  test("removes the objects a purged invoice owned, through its cascades too", async () => {
    const { runRetentionPurge } = await import("../purge")

    const pdf = await makeUpload({ bucket: "documents" })
    const invoice = await makeInvoice({ deletedAt: OLD, pdfUploadId: pdf.id })
    const attachmentFile = await makeUpload({ bucket: "documents" })
    await makeAttachment({ invoiceId: invoice.id, uploadId: attachmentFile.id })
    const creditNotePdf = await makeUpload({ bucket: "documents" })
    await makeCreditNote({ invoiceId: invoice.id, pdfUploadId: creditNotePdf.id })

    const result = await runRetentionPurge({ trashDays: 30, financialDays: 30 }, NOW)

    const remainingUploads = await database.select({ id: uploads.id }).from(uploads)
    const deletedKeys = mocks.deleteObject.mock.calls.map(([bucket, key]) => `${bucket}:${key}`)

    expect(remainingUploads).toEqual([])
    expect(deletedKeys.toSorted()).toEqual(
      [pdf.path, attachmentFile.path, creditNotePdf.path]
        .map((key) => `documents:${key}`)
        .toSorted()
    )
    expect(result.storageObjects).toBe(3)
    expect(await database.select().from(objectDeletions)).toEqual([])
  })

  test("keeps an object another row still references", async () => {
    const { runRetentionPurge } = await import("../purge")

    const shared = await makeUpload({ bucket: "documents" })
    await makeInvoice({ deletedAt: OLD, pdfUploadId: shared.id })
    await makeInvoice({ pdfUploadId: shared.id })

    await runRetentionPurge({ trashDays: 30, financialDays: 30 }, NOW)

    const [survivor] = await database.select().from(uploads).where(eq(uploads.id, shared.id))

    expect(survivor).toBeDefined()
    expect(mocks.deleteObject).not.toHaveBeenCalled()
  })

  test("keeps a template image another template still shows, at any nesting depth", async () => {
    const { runRetentionPurge } = await import("../purge")

    const shared = await makeUpload()
    const own = await makeUpload()
    const nestedImage = (uploadId: string) => [
      makeFrameBlock({
        children: [
          {
            id: crypto.randomUUID(),
            type: "image",
            layout: { x: 0, y: 0, width: 160, height: 160 },
            hidden: false,
            locked: false,
            content: { source: "upload", uploadId, alt: "" }
          }
        ]
      })
    ]
    await makeTemplate({
      deletedAt: OLD,
      blocks: [...nestedImage(shared.id), ...nestedImage(own.id)]
    })
    await makeTemplate({ blocks: nestedImage(shared.id) })

    await runRetentionPurge({ trashDays: 30, financialDays: 30 }, NOW)

    const remaining = (await database.select({ id: uploads.id }).from(uploads)).map((row) => row.id)

    expect(remaining).toEqual([shared.id])
    expect(mocks.deleteObject).toHaveBeenCalledWith("public", own.path)
  })

  test("leaves released objects queued when the store refuses the delete", async () => {
    const { runRetentionPurge } = await import("../purge")

    mocks.deleteObject.mockRejectedValue(new Error("connect ECONNREFUSED"))

    const pdf = await makeUpload({ bucket: "documents" })
    await makeInvoice({ deletedAt: OLD, pdfUploadId: pdf.id })

    await runRetentionPurge({ trashDays: 30, financialDays: 30 }, NOW)

    const [queued] = await database.select().from(objectDeletions)
    const remainingUploads = await database.select().from(uploads)

    expect(remainingUploads).toEqual([])
    expect(queued).toMatchObject({ bucket: "documents", key: pdf.path, attempts: 1 })
  })

  test("purges a client in the same run as the last documents naming it", async () => {
    const { runRetentionPurge } = await import("../purge")

    const client = await makeClient({ deletedAt: OLD })
    await makeInvoice({ clientId: client.id, deletedAt: OLD })

    await runRetentionPurge({ trashDays: 30, financialDays: 30 }, NOW)

    const remaining = await database.select().from(clients).where(eq(clients.id, client.id))

    expect(remaining).toEqual([])
  })

  test("keeps a client a countersigned contract names, even once it is in the trash", async () => {
    const { runRetentionPurge } = await import("../purge")

    const client = await makeClient({ deletedAt: OLD })
    const contract = await makeContract({ clientId: client.id, deletedAt: OLD })
    await makeContractSignature({ contractId: contract.id })

    await runRetentionPurge({ trashDays: 30, financialDays: 30 }, NOW)

    const [survivor] = await database.select().from(clients).where(eq(clients.id, client.id))

    expect(survivor).toBeDefined()
  })
})
