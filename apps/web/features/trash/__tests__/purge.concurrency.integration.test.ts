import { eq, sql } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { clientContacts, clients, projects, timeEntries } from "@/database/schema"

import {
  makeClient,
  makeClientContact,
  makeProject,
  makeSettings,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { holdTransaction, waitForBlockedConnections } from "@/tests/integration/heldTransactions"

const mocks = vi.hoisted(() => ({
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
  emit: vi.fn()
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000861"
const ownerSessionId = "session-purge-concurrency-owner"
const ownerEmail = "owner-purge-concurrency@example.com"

const NOW = new Date("2026-06-01T12:00:00.000Z")

// Deleted 40 days before `NOW`.
const OLD = new Date("2026-04-22T12:00:00.000Z")

async function purge() {
  const { runRetentionPurge } = await import("../purge")

  return runRetentionPurge({ trashDays: 30, financialDays: null }, NOW)
}

async function start(projectId: string) {
  const { startTimer } = await import("@/features/timeTracking/server")

  return startTimer({ projectId, taskId: "", description: "", billable: true, hourlyRate: "" })
}

describe("purging a client while a timer is started on its project", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings()

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  // The contact is deleted after the project and before the client, so holding it stops the purge
  // at the point where the timer could hold the client and wait for the project.
  test("purges both when the purge comes first", async () => {
    const client = await makeClient({ deletedAt: OLD })
    const project = await makeProject({ clientId: client.id, deletedAt: OLD })
    const contact = await makeClientContact({ clientId: client.id, deletedAt: OLD })
    const gate = await holdTransaction((transaction) =>
      transaction
        .select()
        .from(clientContacts)
        .where(eq(clientContacts.id, contact.id))
        .for("update")
    )
    const purging = purge()
    let starting: ReturnType<typeof start> | undefined

    try {
      await waitForBlockedConnections(1)

      starting = start(project.id)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect(await purging).toMatchObject({ totalRows: 3 })
    expect(await starting).toEqual({ error: "Project not found" })
    expect(await database.select().from(clients)).toEqual([])
    expect(await database.select().from(projects)).toEqual([])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // The table lock stops the timer at its insert, with its other locks taken. The project is not in
  // the trash itself: it goes with its client.
  test("purges nothing when the timer comes first, and everything when it runs again", async () => {
    const client = await makeClient({ deletedAt: OLD })
    const project = await makeProject({ clientId: client.id })
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${timeEntries} in share mode`)
    )
    const starting = start(project.id)
    let purging: ReturnType<typeof purge> | undefined

    try {
      await waitForBlockedConnections(1)

      purging = purge()
      purging.catch(() => undefined)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await starting)).toBe(true)
    await expect(purging).rejects.toMatchObject({ cause: { code: "40001" } })
    expect(await database.select().from(clients)).toHaveLength(1)
    expect(await database.select().from(timeEntries)).toHaveLength(1)

    await purge()

    expect(await database.select().from(clients)).toEqual([])
    expect(await database.select().from(timeEntries)).toEqual([])
  })
})
