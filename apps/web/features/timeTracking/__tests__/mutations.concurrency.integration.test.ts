import { eq, sql } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, clients, projects, settings, timeEntries } from "@/database/schema"

import { makeClient, makeProject, makeSettings, makeTimeEntry, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { holdTransaction, waitForBlockedConnections } from "@/tests/integration/heldTransactions"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn(),
  revalidatePath: vi.fn()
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
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000b61"
const ownerSessionId = "session-time-concurrency-owner"
const ownerEmail = "owner-time-concurrency@example.com"

const OLD_RATE = "50.00"
const NEW_RATE = "60.00"

const TIMER_RUNNING = "A timer is already running. Stop it before starting another one"

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

// A project with no rate of its own and an entry already logged on it, so that every write takes
// the rate of the client or of the instance.
async function makeInheritingProject() {
  await makeSettings({ defaultCurrency: "EUR", defaultHourlyRateCents: null })

  const client = await makeClient({
    currency: "EUR",
    defaultHourlyRateCents: toStoredAmount(OLD_RATE, "EUR")
  })
  const project = await makeProject({ clientId: client.id, currency: "EUR" })
  const entry = await makeTimeEntry({ projectId: project.id })

  return { client, project, entry }
}

type Inheriting = Awaited<ReturnType<typeof makeInheritingProject>>

const writes = [
  {
    name: "a timer started",
    write: async ({ project }: Inheriting) => {
      const { startTimer } = await import("../mutations")

      return startTimer(timerInput(project.id))
    }
  },
  {
    name: "an entry logged by hand",
    write: async ({ project }: Inheriting) => {
      const { createManualTimeEntry } = await import("../mutations")

      return createManualTimeEntry(manualInput(project.id))
    }
  },
  {
    name: "an entry edited",
    write: async ({ project, entry }: Inheriting) => {
      const { updateTimeEntry } = await import("../mutations")

      return updateTimeEntry({ ...manualInput(project.id), id: entry.id })
    }
  }
]

function timerInput(projectId: string) {
  return { projectId, taskId: "", description: "Written now", billable: true, hourlyRate: "" }
}

function manualInput(projectId: string) {
  return {
    ...timerInput(projectId),
    startedAt: "2026-08-05T09:00:00.000Z",
    endedAt: "2026-08-05T10:30:00.000Z"
  }
}

const newRateCents = toStoredAmount(NEW_RATE, "EUR")

const changes = [
  {
    // A write that reads one row before this and the other after it finds both rates, or none.
    change: "moves from the client to the instance",
    apply: async (transaction: Transaction, { client }: Inheriting) => {
      await transaction.update(settings).set({ defaultHourlyRateCents: newRateCents })
      await transaction
        .update(clients)
        .set({ defaultHourlyRateCents: null })
        .where(eq(clients.id, client.id))
    }
  },
  {
    change: "changes on the client, with its currency,",
    apply: async (transaction: Transaction, { client }: Inheriting) => {
      await transaction
        .update(clients)
        .set({ currency: "USD", defaultHourlyRateCents: toStoredAmount(NEW_RATE, "USD") })
        .where(eq(clients.id, client.id))
    }
  },
  {
    change: "is set on the project",
    apply: async (transaction: Transaction, { project }: Inheriting) => {
      await transaction
        .update(projects)
        .set({ hourlyRateCents: newRateCents })
        .where(eq(projects.id, project.id))
    }
  }
]

const races = writes.flatMap((write) => changes.map((change) => ({ ...write, ...change })))

async function readWrittenRate(): Promise<number | undefined> {
  const [row] = await database
    .select({ rate: timeEntries.hourlyRateSnapshotCents })
    .from(timeEntries)
    .where(eq(timeEntries.description, "Written now"))

  return row?.rate
}

describe("time logged while its rate changes", () => {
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

  test.each(races)(
    "gives $name the new rate when the rate $change first",
    async ({ write, apply }) => {
      const inheriting = await makeInheritingProject()
      const change = await holdTransaction((transaction) => apply(transaction, inheriting))
      const writing = write(inheriting)

      try {
        await waitForBlockedConnections(1)
      } finally {
        await change.commit()
      }

      expect("data" in (await writing)).toBe(true)
      expect(await readWrittenRate()).toBe(newRateCents)
    }
  )

  // The table lock lets the write read everything it needs and stops it at its own insert or
  // update, while the change waits for the rows that the write has read.
  test.each(races)(
    "gives $name the old rate when the rate $change second",
    async ({ write, apply }) => {
      const inheriting = await makeInheritingProject()
      const gate = await holdTransaction((transaction) =>
        transaction.execute(sql`lock table ${timeEntries} in share mode`)
      )
      const writing = write(inheriting)
      let changing: Promise<void> | undefined

      try {
        await waitForBlockedConnections(1)

        changing = database.transaction((transaction) => apply(transaction, inheriting))

        await waitForBlockedConnections(2)
      } finally {
        await gate.commit()
      }

      await changing

      expect("data" in (await writing)).toBe(true)
      expect(await readWrittenRate()).toBe(toStoredAmount(OLD_RATE, "EUR"))
    }
  )

  test.each(writes)(
    "asks to try again for $name while its project moves to another client",
    async ({ write }) => {
      const inheriting = await makeInheritingProject()
      const otherClient = await makeClient()
      const move = await holdTransaction((transaction) =>
        transaction
          .update(projects)
          .set({ clientId: otherClient.id })
          .where(eq(projects.id, inheriting.project.id))
      )
      const writing = write(inheriting)

      try {
        await waitForBlockedConnections(1)
      } finally {
        await move.commit()
      }

      expect(await writing).toEqual({
        error: "This project has just moved to another client. Try again"
      })
      expect(await database.select().from(timeEntries)).toEqual([inheriting.entry])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  // The table lock lets both starts find no timer running, and stops both at their insert.
  test("starts one timer and says that one runs when two are started together", async () => {
    const { startTimer } = await import("../mutations")

    const { project } = await makeInheritingProject()
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${timeEntries} in share mode`)
    )
    const starts = [startTimer(timerInput(project.id)), startTimer(timerInput(project.id))]

    try {
      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    const results = await Promise.all(starts)

    expect(results).toContainEqual({ data: { id: expect.any(String) } })
    expect(results).toContainEqual({ error: TIMER_RUNNING })
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("says that a timer runs when a deleted one is restored while it does", async () => {
    const { restoreTimeEntry, startTimer } = await import("../mutations")

    const { project } = await makeInheritingProject()
    const deleted = await makeTimeEntry({
      projectId: project.id,
      userId: ownerId,
      endedAt: null,
      durationSeconds: null,
      deletedAt: new Date("2026-08-05T09:00:00.000Z")
    })

    await startTimer(timerInput(project.id))

    expect(await restoreTimeEntry({ id: deleted.id })).toEqual({ error: TIMER_RUNNING })
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })
  test("says that a timer deleted while its stop waits is not running", async () => {
    const { stopTimer } = await import("../mutations")

    const { project } = await makeInheritingProject()
    const running = await makeTimeEntry({
      projectId: project.id,
      userId: ownerId,
      endedAt: null,
      durationSeconds: null
    })
    const deletedAt = new Date("2026-08-05T09:00:00.000Z")
    const deletion = await holdTransaction((transaction) =>
      transaction.update(timeEntries).set({ deletedAt }).where(eq(timeEntries.id, running.id))
    )
    const stopping = stopTimer({ id: running.id })

    try {
      await waitForBlockedConnections(1)
    } finally {
      await deletion.commit()
    }

    const [stored] = await database.select().from(timeEntries).where(eq(timeEntries.id, running.id))

    expect(await stopping).toEqual({ error: "That timer is not running" })
    expect(stored).toMatchObject({ deletedAt, endedAt: null, durationSeconds: null })
    expect(mocks.emit).not.toHaveBeenCalled()
  })
})
