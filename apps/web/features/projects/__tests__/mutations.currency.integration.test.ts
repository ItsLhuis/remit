import { asc, sql } from "drizzle-orm"

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, projects, tasks, timeEntries } from "@/database/schema"

import {
  makeClient,
  makeProject,
  makeSettings,
  makeTask,
  makeTimeEntry,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { holdTransaction, waitForBlockedConnections } from "@/tests/integration/heldTransactions"

const mocks = vi.hoisted(() => ({
  auditInsertFailure: vi.fn(),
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

vi.mock("@/lib/audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/audit")>("@/lib/audit")

  return {
    ...actual,
    writeAuditEntry: async (...args: Parameters<typeof actual.writeAuditEntry>) => {
      mocks.auditInsertFailure()

      await actual.writeAuditEntry(...args)
    }
  }
})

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

const ownerId = "00000000-0000-4000-8000-000000000971"
const ownerSessionId = "session-projects-currency-owner"
const ownerEmail = "owner-projects-currency@example.com"

const DELETED_AT = new Date("2026-08-05T09:00:00.000Z")

const JUST_MOVED = "This project has just moved to another client. Try again"
const FIXED_BY_TIME =
  "This project has time logged in EUR, so it cannot move to a client in JPY. Time in the trash counts too"

async function save(projectId: string, clientId: string, overrides?: Record<string, string>) {
  const { updateProject } = await import("../mutations")

  return updateProject({
    id: projectId,
    clientId,
    name: "Website",
    budget: "",
    hourlyRate: "",
    startDate: "",
    endDate: "",
    description: "",
    ...overrides
  })
}

async function start(projectId: string) {
  const { startTimer } = await import("@/features/timeTracking/server")

  return startTimer({ projectId, taskId: "", description: "", billable: true, hourlyRate: "" })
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

// A project in EUR, and a client in JPY that it can move to.
async function makeMove() {
  const client = await makeClient({ currency: "EUR" })
  const newClient = await makeClient({ currency: "JPY" })
  const project = await makeProject({
    clientId: client.id,
    name: "Website",
    currency: "EUR",
    hourlyRateCents: 5000
  })

  return { client, newClient, project }
}

beforeEach(async () => {
  vi.clearAllMocks()

  await makeUser({ id: ownerId, email: ownerEmail })
  await makeSettings({ defaultCurrency: "EUR", defaultHourlyRateCents: null })

  mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
  mocks.getSession.mockResolvedValue({
    session: { id: ownerSessionId },
    user: { id: ownerId, email: ownerEmail }
  })
  mocks.getCurrentRole.mockResolvedValue("owner")
})

afterEach(() => {
  mocks.auditInsertFailure.mockReset()
})

test("creates no project when its audit entry cannot be written", async () => {
  const { createProject } = await import("../mutations")

  const client = await makeClient({ currency: "EUR" })

  mocks.auditInsertFailure.mockImplementationOnce(() => {
    throw new Error("audit insert refused")
  })

  const result = await createProject({
    clientId: client.id,
    name: "Website",
    budget: "",
    hourlyRate: "",
    startDate: "",
    endDate: "",
    description: "",
    status: "active"
  })

  expect(result).toEqual({ error: "Failed to create project" })
  expect(await database.select().from(projects)).toEqual([])
  expect(await database.select().from(auditLogs)).toEqual([])
  expect(mocks.emit).not.toHaveBeenCalled()
})

describe("moving a project to a client in another currency", () => {
  test("keeps the numbers of its tasks, the ones in the trash included", async () => {
    const { newClient, project } = await makeMove()
    const live = await makeTask({ projectId: project.id, title: "Live", hourlyRateCents: 4500 })
    const trashed = await makeTask({
      projectId: project.id,
      title: "Trashed",
      hourlyRateCents: 4000,
      deletedAt: DELETED_AT
    })

    const result = await save(project.id, newClient.id, { budget: "1500" })

    expect(result).toEqual({
      data: { project: expect.objectContaining({ currency: "JPY", budget: "1500" }) }
    })
    expect(
      await database
        .select({ title: tasks.title, hourlyRateCents: tasks.hourlyRateCents })
        .from(tasks)
        .orderBy(asc(tasks.title))
    ).toEqual([
      { title: "Live", hourlyRateCents: 45 },
      { title: "Trashed", hourlyRateCents: 40 }
    ])

    const changedFields = ["clientId", "currency", "budgetCents", "hourlyRateCents"]
    const taskMoved = { projectId: project.id, changedFields: ["hourlyRateCents"] }
    const entries = await database.select().from(auditLogs)

    expect(entries).toHaveLength(3)
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "project.updated",
          targetEntityId: project.id,
          metadata: { changedFields }
        }),
        expect.objectContaining({
          event: "task.updated",
          targetEntityId: live.id,
          metadata: taskMoved
        }),
        expect.objectContaining({
          event: "task.updated",
          targetEntityId: trashed.id,
          metadata: taskMoved
        })
      ])
    )
    expect(mocks.emit.mock.calls).toEqual([
      ["project.updated", { projectId: project.id, userId: ownerId, changedFields }]
    ])
  })

  test("keeps the numbers of its tasks in a currency with more decimals", async () => {
    const { project } = await makeMove()
    const newClient = await makeClient({ currency: "KWD" })

    await makeTask({ projectId: project.id, title: "Live", hourlyRateCents: 4500 })
    await makeTask({
      projectId: project.id,
      title: "Trashed",
      hourlyRateCents: 4000,
      deletedAt: DELETED_AT
    })

    const result = await save(project.id, newClient.id, { budget: "1500", hourlyRate: "50.000" })

    expect("data" in result).toBe(true)
    expect(await database.select().from(projects)).toMatchObject([
      { currency: "KWD", budgetCents: 1_500_000, hourlyRateCents: 50_000 }
    ])
    expect(
      await database
        .select({ title: tasks.title, hourlyRateCents: tasks.hourlyRateCents })
        .from(tasks)
        .orderBy(asc(tasks.title))
    ).toEqual([
      { title: "Live", hourlyRateCents: 45_000 },
      { title: "Trashed", hourlyRateCents: 40_000 }
    ])
  })

  test.each([
    {
      name: "a task",
      task: { deletedAt: null },
      message:
        "The hourly rate of task Layout in project Website is a number that JPY cannot hold. Change it first"
    },
    {
      name: "a task in the trash",
      task: { deletedAt: DELETED_AT },
      message:
        "The hourly rate of task Layout in project Website is a number that JPY cannot hold. Restore the task from the trash and change it first"
    }
  ])("is refused and changes nothing when the rate of $name is 49.50", async (refused) => {
    const { newClient, project } = await makeMove()
    const task = await makeTask({
      projectId: project.id,
      title: "Layout",
      hourlyRateCents: 4950,
      ...refused.task
    })

    const result = await save(project.id, newClient.id)

    expect(result).toEqual({ error: refused.message })
    expect(await database.select().from(projects)).toEqual([project])
    expect(await database.select().from(tasks)).toEqual([task])
    expect(await database.select().from(auditLogs)).toEqual([])
    expect(mocks.emit).not.toHaveBeenCalled()
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // The entry of the project is stored by then.
  test("changes nothing when the audit entry of a task cannot be written", async () => {
    const { newClient, project } = await makeMove()
    const task = await makeTask({ projectId: project.id, hourlyRateCents: 4500 })

    mocks.auditInsertFailure
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error("audit insert refused")
      })

    const result = await save(project.id, newClient.id)

    expect(result).toEqual({ error: "Failed to update project" })
    expect(await database.select().from(projects)).toEqual([project])
    expect(await database.select().from(tasks)).toEqual([task])
    expect(await database.select().from(auditLogs)).toEqual([])
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  test.each([
    { name: "time", deletedAt: null },
    { name: "time in the trash", deletedAt: DELETED_AT }
  ])("is refused when the project has $name", async ({ deletedAt }) => {
    const { newClient, project } = await makeMove()

    await makeTimeEntry({ projectId: project.id, deletedAt })

    // The amount is refused in JPY as well, and correcting it would not help.
    const result = await save(project.id, newClient.id, { budget: "750.00" })

    expect(result).toEqual({ error: FIXED_BY_TIME })
    expect(await database.select().from(projects)).toEqual([project])
    expect(await database.select().from(auditLogs)).toEqual([])
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  test("moves a project with time to a client in the same currency", async () => {
    const { project } = await makeMove()
    const newClient = await makeClient({ currency: null })
    const task = await makeTask({ projectId: project.id, hourlyRateCents: 4950 })
    const entry = await makeTimeEntry({ projectId: project.id })

    const result = await save(project.id, newClient.id, { hourlyRate: "50.00" })
    const [stored] = await database.select().from(projects)

    expect("data" in result).toBe(true)
    expect(stored).toMatchObject({
      clientId: newClient.id,
      currency: "EUR",
      hourlyRateCents: 5000
    })
    expect(await database.select().from(tasks)).toEqual([task])
    expect(await database.select().from(timeEntries)).toEqual([entry])
  })
})

describe("moving a project to a client whose currency changes", () => {
  // The table lock stops the first one where it locks the tasks. By then the change has found the
  // projects of the client, and the move has stored the project with its new client.
  async function runBoth(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${tasks} in exclusive mode`)
    )
    const firstWrite = first()
    let secondWrite: Promise<unknown> | undefined

    try {
      await waitForBlockedConnections(1)

      secondWrite = second()

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    return [await firstWrite, await secondWrite]
  }

  async function makeMoveToDollars() {
    const client = await makeClient({ currency: "EUR" })
    const newClient = await makeClient({ currency: "USD" })
    const project = await makeProject({ clientId: client.id, currency: "EUR" })

    await makeProject({ clientId: newClient.id, name: "Already there", currency: "USD" })

    return { newClient, project }
  }

  test("stores the project in the new currency when the change came first", async () => {
    const { newClient, project } = await makeMoveToDollars()

    const results = await runBoth(
      () => saveClientCurrency(newClient.id, "JPY"),
      () => save(project.id, newClient.id)
    )

    expect(results).toEqual([
      { data: { client: expect.objectContaining({ currency: "JPY" }) } },
      { data: { project: expect.objectContaining({ currency: "JPY" }) } }
    ])
    expect(await database.select().from(projects)).toMatchObject([
      { clientId: newClient.id, currency: "JPY" },
      { clientId: newClient.id, currency: "JPY" }
    ])
  })

  test("moves the project along with the client when the change came second", async () => {
    const { newClient, project } = await makeMoveToDollars()

    const results = await runBoth(
      () => save(project.id, newClient.id, { budget: "1500.00" }),
      () => saveClientCurrency(newClient.id, "JPY")
    )

    expect(results).toEqual([
      { data: { project: expect.objectContaining({ id: project.id }) } },
      { data: { client: expect.objectContaining({ currency: "JPY" }) } }
    ])
    expect(
      await database
        .select({ name: projects.name, currency: projects.currency, budget: projects.budgetCents })
        .from(projects)
        .orderBy(asc(projects.name))
    ).toEqual([
      { name: "Already there", currency: "JPY", budget: null },
      { name: "Website", currency: "JPY", budget: 1500 }
    ])
  })
})

describe("moving a project while it is written", () => {
  // The table lock stops the timer at its insert, with its other locks taken.
  test("is refused when a timer was started on it first", async () => {
    const { newClient, project } = await makeMove()
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${timeEntries} in share mode`)
    )
    const starting = start(project.id)
    let moving: ReturnType<typeof save> | undefined

    try {
      await waitForBlockedConnections(1)

      moving = save(project.id, newClient.id)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await starting)).toBe(true)
    expect(await moving).toEqual({ error: FIXED_BY_TIME })

    const [entry] = await database.select().from(timeEntries)

    expect(entry?.hourlyRateSnapshotCents).toBe(5000)
    expect(await database.select().from(projects)).toEqual([project])
  })

  // The table lock stops the move at its audit entry, once the project is written.
  test.each([
    { name: "a timer", write: start },
    {
      name: "a save that leaves it with its old client",
      write: async (projectId: string, clientId: string) => save(projectId, clientId)
    }
  ])("asks to try again for $name that comes second", async ({ write }) => {
    const { client, newClient, project } = await makeMove()
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${auditLogs} in share mode`)
    )
    const moving = save(project.id, newClient.id)
    let writing: Promise<unknown> | undefined

    try {
      await waitForBlockedConnections(1)

      writing = write(project.id, client.id)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await moving)).toBe(true)
    expect(await writing).toEqual({ error: JUST_MOVED })
    expect(await database.select().from(projects)).toMatchObject([
      { clientId: newClient.id, currency: "JPY" }
    ])
    expect(await database.select().from(timeEntries)).toEqual([])
  })
})
