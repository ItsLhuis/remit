import { asc, eq, sql } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, clients, projects, tasks } from "@/database/schema"

import { makeClient, makeProject, makeTask, makeUser } from "@/tests/factories"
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

const ownerId = "00000000-0000-4000-8000-000000000a61"
const ownerSessionId = "session-tasks-concurrency-owner"
const ownerEmail = "owner-tasks-concurrency@example.com"

const TYPED_RATE = "12.34"

const LOWEST_TASK_ID = "00000000-0000-4000-8000-000000000a71"
const MIDDLE_TASK_ID = "00000000-0000-4000-8000-000000000a72"
const HIGHEST_TASK_ID = "00000000-0000-4000-8000-000000000a73"

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

async function makeProjectWithTask() {
  const project = await makeProject({ currency: "EUR" })
  const task = await makeTask({ projectId: project.id, hourlyRateCents: null })

  return { project, task }
}

type ProjectWithTask = Awaited<ReturnType<typeof makeProjectWithTask>>

const writes = [
  {
    name: "a new task",
    write: async ({ project }: ProjectWithTask) => {
      const { createTask } = await import("../mutations")

      return createTask({ ...taskInput(), projectId: project.id })
    }
  },
  {
    name: "an edited task",
    write: async ({ task }: ProjectWithTask) => {
      const { updateTask } = await import("../mutations")

      return updateTask({ ...taskInput(), id: task.id })
    }
  }
]

function taskInput() {
  return {
    title: "Written now",
    description: "",
    status: "todo",
    priority: "normal",
    dueDate: "",
    hourlyRate: TYPED_RATE
  }
}

async function saveClientCurrency(clientId: string, currency: string) {
  const { updateClient } = await import("@/features/clients/server")

  return updateClient({
    id: clientId,
    name: "Acme Studio",
    email: "billing@example.com",
    phone: "",
    currency,
    locale: "",
    taxId: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    state: "",
    postalCode: "",
    country: "",
    notes: "",
    website: "",
    defaultHourlyRate: ""
  })
}

function changeCurrency(transaction: Transaction, { project }: ProjectWithTask) {
  return transaction.update(projects).set({ currency: "JPY" }).where(eq(projects.id, project.id))
}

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

describe("a task saved while the currency of its project changes", () => {
  test.each(writes)(
    "reads the rate of $name in the new currency when the change came first",
    async ({ write }) => {
      const existing = await makeProjectWithTask()
      const change = await holdTransaction((transaction) => changeCurrency(transaction, existing))
      const writing = write(existing)

      try {
        await waitForBlockedConnections(1)
      } finally {
        await change.commit()
      }

      expect(await writing).toEqual({ error: "Amounts in JPY cannot have decimals" })
      expect(await database.select().from(tasks)).toEqual([existing.task])
      expect(await database.select().from(auditLogs)).toEqual([])
    }
  )

  // The table lock lets the write read everything it needs and stops it at its own insert or
  // update, while the change waits for the project that the write has read.
  test.each(writes)(
    "makes the change wait for $name when the change came second",
    async ({ write }) => {
      const existing = await makeProjectWithTask()
      const gate = await holdTransaction((transaction) =>
        transaction.execute(sql`lock table ${tasks} in share mode`)
      )
      const writing = write(existing)
      let changing: Promise<unknown> | undefined

      try {
        await waitForBlockedConnections(1)

        changing = database.transaction((transaction) => changeCurrency(transaction, existing))

        await waitForBlockedConnections(2)
      } finally {
        await gate.commit()
      }

      await changing

      const [written] = await database.select().from(tasks).where(eq(tasks.title, "Written now"))

      expect("data" in (await writing)).toBe(true)
      expect(written?.hourlyRateCents).toBe(toStoredAmount(TYPED_RATE, "EUR"))
    }
  )

  test.each(writes)(
    "asks to try again for $name while its project moves to another client",
    async ({ write }) => {
      const existing = await makeProjectWithTask()
      const otherClient = await makeClient()
      const move = await holdTransaction((transaction) =>
        transaction
          .update(projects)
          .set({ clientId: otherClient.id })
          .where(eq(projects.id, existing.project.id))
      )
      const writing = write(existing)

      try {
        await waitForBlockedConnections(1)
      } finally {
        await move.commit()
      }

      expect(await writing).toEqual({
        error: "This project has just moved to another client. Try again"
      })
      expect(await database.select().from(tasks)).toEqual([existing.task])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )
})

// The tasks are stored from the highest id to the lowest. With statistics, PostgreSQL reads such a
// small table from its start, so an UPDATE alone locks them in that order. The gate holds the
// lowest, the first one that the change locks.
test("repacks a column while the client of its project changes currency", async () => {
  const client = await makeClient({ currency: "EUR" })
  const project = await makeProject({ clientId: client.id, currency: "EUR" })
  const shared = { projectId: project.id, status: "todo", hourlyRateCents: 5000 } as const
  const last = await makeTask({ ...shared, id: HIGHEST_TASK_ID, position: 3 })
  const middle = await makeTask({ ...shared, id: MIDDLE_TASK_ID, position: 2 })
  const first = await makeTask({ ...shared, id: LOWEST_TASK_ID, position: 1 })
  const { reorderTask } = await import("../mutations")

  await database.execute(sql`analyze ${tasks}`)

  const gate = await holdTransaction((transaction) =>
    transaction
      .select({ id: tasks.id })
      .from(tasks)
      .where(eq(tasks.id, LOWEST_TASK_ID))
      .for("no key update")
  )
  const changing = saveClientCurrency(client.id, "USD")
  let reordering: ReturnType<typeof reorderTask> | undefined

  try {
    await waitForBlockedConnections(1)

    reordering = reorderTask({ id: last.id, toIndex: 1 })

    await waitForBlockedConnections(2)
  } finally {
    await gate.commit()
  }

  expect("data" in (await changing)).toBe(true)
  expect(await reordering).toEqual({ data: { task: expect.objectContaining({ id: last.id }) } })
  expect(await database.select({ currency: clients.currency }).from(clients)).toEqual([
    { currency: "USD" }
  ])
  expect(
    await database
      .select({ id: tasks.id, position: tasks.position })
      .from(tasks)
      .orderBy(asc(tasks.position))
  ).toEqual([
    { id: first.id, position: 1000 },
    { id: last.id, position: 2000 },
    { id: middle.id, position: 3000 }
  ])
  expect(mocks.loggerError).not.toHaveBeenCalled()
})
