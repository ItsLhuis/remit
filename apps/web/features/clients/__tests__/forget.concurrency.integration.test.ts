import { eq, sql } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import {
  auditLogs,
  clientContacts,
  clients,
  invoices,
  projects,
  proposals,
  recurringInvoices,
  timeEntries
} from "@/database/schema"

import {
  makeClient,
  makeClientContact,
  makeProject,
  makeProposal,
  makeRecurringInvoice,
  makeSettings,
  makeTimeEntry,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { holdTransaction, waitForBlockedConnections } from "@/tests/integration/heldTransactions"

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn()
}))

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn()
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
  getCurrentRole: mocks.getCurrentRole,
  getSession: mocks.getSession
}))

vi.mock("@/lib/events", () => ({
  emit: mocks.emit
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000911"
const ownerSessionId = "session-forget-concurrency-owner"
const ownerEmail = "owner-forget-concurrency@example.com"

const CLIENT_NAME = "Acme Studio"

async function makeClientWithTime() {
  await makeSettings()

  const client = await makeClient({ name: CLIENT_NAME })
  const project = await makeProject({ clientId: client.id })
  const entry = await makeTimeEntry({ projectId: project.id })

  return { client, project, entry }
}

async function forget(clientId: string) {
  const { forgetClient } = await import("../forgetMutations")

  return forgetClient({ id: clientId, confirmation: CLIENT_NAME })
}

async function edit(entry: { id: string; projectId: string }) {
  const { updateTimeEntry } = await import("@/features/timeTracking/server")

  return updateTimeEntry({
    id: entry.id,
    projectId: entry.projectId,
    taskId: "",
    description: "Edited",
    billable: true,
    hourlyRate: "",
    startedAt: "2026-08-05T09:00:00.000Z",
    endedAt: "2026-08-05T10:30:00.000Z"
  })
}

async function bill(entry: { id: string }) {
  const { convertBillableWork } = await import("@/features/invoices/billing")

  return convertBillableWork({
    timeEntryIds: [entry.id],
    expenseIds: [],
    grouping: "entry",
    targetInvoiceId: null
  })
}

async function lockFreeProjects() {
  return database.select().from(projects).for("key share", { skipLocked: true })
}

async function readErasures() {
  return database.select().from(auditLogs).where(eq(auditLogs.event, "client.forgotten"))
}

describe("erasing a client while its records are in use", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  // The contact is deleted after the projects and before the client, so holding it stops the
  // erasure at the point where the edit could hold the client and wait for the project.
  test("erases the client while an entry of it is being edited", async () => {
    const { client, entry } = await makeClientWithTime()
    const contact = await makeClientContact({ clientId: client.id })
    const gate = await holdTransaction((transaction) =>
      transaction
        .select()
        .from(clientContacts)
        .where(eq(clientContacts.id, contact.id))
        .for("update")
    )
    const erasing = forget(client.id)
    let editing: ReturnType<typeof edit> | undefined

    try {
      await waitForBlockedConnections(1)

      editing = edit(entry)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect(await erasing).toEqual({ data: { id: client.id } })
    expect(await editing).toEqual({ error: "Project not found" })
    expect(await database.select().from(clients)).toEqual([])
    expect(await database.select().from(timeEntries)).toEqual([])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // The table lock stops the edit at its own update, with its other locks taken.
  test("erases the client once an edit that was saving has saved", async () => {
    const { client, entry } = await makeClientWithTime()
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${timeEntries} in share mode`)
    )
    const editing = edit(entry)
    let erasing: ReturnType<typeof forget> | undefined

    try {
      await waitForBlockedConnections(1)

      erasing = forget(client.id)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await editing)).toBe(true)
    expect(await erasing).toEqual({ data: { id: client.id } })
    expect(await database.select().from(clients)).toEqual([])
    expect(await database.select().from(projects)).toEqual([])
    expect(await database.select().from(timeEntries)).toEqual([])
    expect(await readErasures()).toEqual([
      expect.objectContaining({
        targetEntityId: client.id,
        metadata: expect.objectContaining({
          deletedCounts: expect.objectContaining({ clients: 1, projects: 1, time_entries: 1 })
        })
      })
    ])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // The table lock stops the billing at the insert of its invoice, with the entry held.
  test("erases the client once a billing of its time that was saving has saved", async () => {
    const { client, entry } = await makeClientWithTime()
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${invoices} in share mode`)
    )
    const billing = bill(entry)
    let erasing: ReturnType<typeof forget> | undefined

    try {
      await waitForBlockedConnections(1)

      erasing = forget(client.id)

      await waitForBlockedConnections(2)

      // The erasure waits before it holds anything, so the billing can still reach the project.
      expect(await lockFreeProjects()).toHaveLength(1)
    } finally {
      await gate.commit()
    }

    expect(await billing).toEqual({ data: { invoice: expect.anything() } })
    expect(await erasing).toEqual({ data: { id: client.id } })
    expect(await database.select().from(clients)).toEqual([])
    expect(await database.select().from(invoices)).toEqual([])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // The other transaction takes the locks of an edit that moves a schedule, one after the other. It
  // never looks for a deadlock itself, so Postgres always refuses the erasure.
  test("erases the client on the next attempt when a deadlock refused it", async () => {
    const { client } = await makeClientWithTime()
    const proposal = await makeProposal({ clientId: client.id })
    const schedule = await makeRecurringInvoice({ clientId: client.id })
    const scheduleHeld = Promise.withResolvers<void>()
    const clientHeld = Promise.withResolvers<void>()

    const move = database.transaction(async (transaction) => {
      await transaction.execute(sql`set local deadlock_timeout = '1min'`)
      await transaction
        .select()
        .from(recurringInvoices)
        .where(eq(recurringInvoices.id, schedule.id))
        .for("update")

      scheduleHeld.resolve()

      await clientHeld.promise

      await transaction.select().from(clients).where(eq(clients.id, client.id)).for("key share")
    })

    await scheduleHeld.promise

    const gate = await holdTransaction((transaction) =>
      transaction.select().from(proposals).where(eq(proposals.id, proposal.id)).for("update")
    )
    const erasing = forget(client.id)

    try {
      await waitForBlockedConnections(1)

      clientHeld.resolve()

      await waitForBlockedConnections(2)
    } finally {
      clientHeld.resolve()

      await gate.commit()
    }

    await move

    expect(await erasing).toEqual({ data: { id: client.id } })
    expect(await database.select().from(clients)).toEqual([])
    expect(await readErasures()).toHaveLength(1)
  })

  test("gives up after five attempts that Postgres refuses, and erases nothing", async () => {
    const { forgetClientWrite } = await import("../forget")
    const { client } = await makeClientWithTime()
    const refusal = Object.assign(new Error("could not serialize access"), { code: "40001" })
    const refuse = vi.fn().mockRejectedValue(refusal)

    await expect(forgetClientWrite(client.id, refuse)).rejects.toBe(refusal)

    expect(refuse).toHaveBeenCalledTimes(5)
    expect(await database.select().from(clients)).toHaveLength(1)
    expect(await database.select().from(timeEntries)).toHaveLength(1)
  })
})
