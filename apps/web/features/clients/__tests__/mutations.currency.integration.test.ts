import { asc, eq, sql } from "drizzle-orm"

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import {
  auditLogs,
  clients,
  invoices,
  projects,
  proposals,
  tasks,
  timeEntries
} from "@/database/schema"

import {
  makeClient,
  makeInvoice,
  makeProject,
  makeProposal,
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

const ownerId = "00000000-0000-4000-8000-000000000471"
const ownerSessionId = "session-clients-currency-owner"
const ownerEmail = "owner-clients-currency@example.com"

const DELETED_AT = new Date("2026-08-05T09:00:00.000Z")

async function saveCurrency(clientId: string, currency: string) {
  const { updateClient } = await import("../mutations")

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

async function start(projectId: string) {
  const { startTimer } = await import("@/features/timeTracking/server")

  return startTimer({ projectId, taskId: "", description: "", billable: true, hourlyRate: "" })
}

async function create(clientId: string, budget: string) {
  const { createProject } = await import("@/features/projects/server")

  return createProject({
    clientId,
    name: "Website",
    budget,
    hourlyRate: "",
    startDate: "",
    endDate: "",
    description: "",
    status: "active"
  })
}

function refuseAuditEntry(position: number) {
  for (let accepted = 1; accepted < position; accepted += 1) {
    mocks.auditInsertFailure.mockImplementationOnce(() => undefined)
  }

  mocks.auditInsertFailure.mockImplementationOnce(() => {
    throw new Error("audit insert refused")
  })
}

async function readProjects() {
  return database
    .select({
      name: projects.name,
      currency: projects.currency,
      budgetCents: projects.budgetCents,
      hourlyRateCents: projects.hourlyRateCents
    })
    .from(projects)
    .orderBy(asc(projects.name))
}

async function readTaskRates() {
  return database
    .select({ title: tasks.title, hourlyRateCents: tasks.hourlyRateCents })
    .from(tasks)
    .orderBy(asc(tasks.title))
}

async function readAuditEntries() {
  return database
    .select({
      event: auditLogs.event,
      target: auditLogs.targetEntityId,
      metadata: auditLogs.metadata
    })
    .from(auditLogs)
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

describe("changing the currency of a client", () => {
  // 1,500.00 and 50.00 an hour, in the currency of each project.
  test("keeps the numbers of its projects with no time, the ones in the trash included", async () => {
    const client = await makeClient({ currency: "EUR" })
    const shared = { clientId: client.id, budgetCents: 150_000, hourlyRateCents: 5000 }
    const live = await makeProject({ ...shared, name: "Live" })
    const trashed = await makeProject({ ...shared, name: "Trashed", deletedAt: DELETED_AT })
    const other = await makeProject({
      clientId: client.id,
      name: "Other currency",
      currency: "KWD",
      budgetCents: 1_500_000,
      hourlyRateCents: null
    })
    const liveTask = await makeTask({
      projectId: live.id,
      title: "Live",
      hourlyRateCents: 4500
    })
    const trashedTask = await makeTask({
      projectId: live.id,
      title: "Trashed",
      hourlyRateCents: 4000,
      deletedAt: DELETED_AT
    })

    await makeTask({ projectId: trashed.id, title: "Unrated", hourlyRateCents: null })

    const result = await saveCurrency(client.id, "JPY")

    expect(result).toEqual({ data: { client: expect.objectContaining({ currency: "JPY" }) } })
    expect(await readProjects()).toEqual([
      { name: "Live", currency: "JPY", budgetCents: 1500, hourlyRateCents: 50 },
      { name: "Other currency", currency: "JPY", budgetCents: 1500, hourlyRateCents: null },
      { name: "Trashed", currency: "JPY", budgetCents: 1500, hourlyRateCents: 50 }
    ])
    expect(await readTaskRates()).toEqual([
      { title: "Live", hourlyRateCents: 45 },
      { title: "Trashed", hourlyRateCents: 40 },
      { title: "Unrated", hourlyRateCents: null }
    ])

    const allMoved = { changedFields: ["currency", "budgetCents", "hourlyRateCents"] }
    const budgetMoved = { changedFields: ["currency", "budgetCents"] }
    const taskMoved = { projectId: live.id, changedFields: ["hourlyRateCents"] }
    const entries = await readAuditEntries()

    expect(entries).toHaveLength(6)
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: "client.updated", target: client.id }),
        { event: "project.updated", target: live.id, metadata: allMoved },
        { event: "project.updated", target: trashed.id, metadata: allMoved },
        { event: "project.updated", target: other.id, metadata: budgetMoved },
        { event: "task.updated", target: liveTask.id, metadata: taskMoved },
        { event: "task.updated", target: trashedTask.id, metadata: taskMoved }
      ])
    )

    expect(mocks.emit).toHaveBeenCalledTimes(4)
    expect(mocks.emit).toHaveBeenCalledWith(
      "client.updated",
      expect.objectContaining({ clientId: client.id })
    )
    expect(mocks.emit).toHaveBeenCalledWith("project.updated", {
      projectId: live.id,
      userId: ownerId,
      ...allMoved
    })
    expect(mocks.emit).toHaveBeenCalledWith("project.updated", {
      projectId: trashed.id,
      userId: ownerId,
      ...allMoved
    })
    expect(mocks.emit).toHaveBeenCalledWith("project.updated", {
      projectId: other.id,
      userId: ownerId,
      ...budgetMoved
    })
  })

  // 1,500.00 and 50.00 an hour, and a task at 45.00.
  test("keeps the numbers of its projects in a currency with more decimals", async () => {
    const client = await makeClient({ currency: "EUR" })
    const shared = { clientId: client.id, budgetCents: 150_000, hourlyRateCents: 5000 }
    const live = await makeProject({ ...shared, name: "Live" })
    const trashed = await makeProject({ ...shared, name: "Trashed", deletedAt: DELETED_AT })

    await makeTask({ projectId: live.id, title: "Live", hourlyRateCents: 4500 })
    await makeTask({
      projectId: trashed.id,
      title: "Trashed",
      hourlyRateCents: 4500,
      deletedAt: DELETED_AT
    })

    const result = await saveCurrency(client.id, "KWD")

    expect("data" in result).toBe(true)
    expect(await readProjects()).toEqual([
      { name: "Live", currency: "KWD", budgetCents: 1_500_000, hourlyRateCents: 50_000 },
      { name: "Trashed", currency: "KWD", budgetCents: 1_500_000, hourlyRateCents: 50_000 }
    ])
    expect(await readTaskRates()).toEqual([
      { title: "Live", hourlyRateCents: 45_000 },
      { title: "Trashed", hourlyRateCents: 45_000 }
    ])
  })

  // 49.50 cannot be kept in JPY, so the change would be refused if either project moved.
  test("leaves a project with logged time as it is, the time in the trash included", async () => {
    const client = await makeClient({ currency: "EUR" })
    const billed = await makeProject({ clientId: client.id, budgetCents: 4950 })
    const trashed = await makeProject({ clientId: client.id, budgetCents: 4950 })
    const invoice = await makeInvoice({ projectId: billed.id })
    const task = await makeTask({ projectId: billed.id, hourlyRateCents: 4950 })

    await makeTimeEntry({ projectId: billed.id, invoicedInId: invoice.id })
    await makeTimeEntry({ projectId: trashed.id, deletedAt: DELETED_AT })

    const result = await saveCurrency(client.id, "JPY")
    const stored = await database.select().from(projects)

    expect("data" in result).toBe(true)
    expect(stored).toHaveLength(2)
    expect(stored).toEqual(expect.arrayContaining([billed, trashed]))
    expect(await database.select().from(tasks)).toEqual([task])
    expect((await readAuditEntries()).map(({ event }) => event)).toEqual(["client.updated"])
    expect(mocks.emit).toHaveBeenCalledTimes(1)
  })

  test("leaves its documents as they are", async () => {
    const client = await makeClient({ currency: "EUR" })
    const project = await makeProject({ clientId: client.id })
    const invoice = await makeInvoice({ projectId: project.id, currency: "EUR" })
    const proposal = await makeProposal({ projectId: project.id, currency: "EUR" })

    await saveCurrency(client.id, "JPY")

    expect(await readProjects()).toMatchObject([{ currency: "JPY" }])
    expect(await database.select().from(invoices)).toEqual([invoice])
    expect(await database.select().from(proposals)).toEqual([proposal])
  })

  test("moves its projects when it followed the default currency until then", async () => {
    const client = await makeClient({ currency: null })

    await makeProject({ clientId: client.id, name: "Website", budgetCents: 150_000 })

    await saveCurrency(client.id, "JPY")

    expect(await readProjects()).toEqual([
      { name: "Website", currency: "JPY", budgetCents: 1500, hourlyRateCents: null }
    ])
  })

  test.each([
    { name: "is saved in the currency it has", currency: "EUR" },
    { name: "names the default currency it followed", currency: null }
  ])("moves no project when the client $name", async ({ currency }) => {
    const client = await makeClient({ currency })
    const project = await makeProject({ clientId: client.id, currency: "JPY", budgetCents: 1500 })

    const result = await saveCurrency(client.id, "EUR")

    expect("data" in result).toBe(true)
    expect(await database.select().from(projects)).toEqual([project])
    expect((await readAuditEntries()).map(({ event }) => event)).toEqual(["client.updated"])
    expect(mocks.emit).toHaveBeenCalledTimes(1)
  })

  test.each([
    {
      name: "a budget",
      project: { budgetCents: 4950 },
      task: {},
      message: "The budget of project Website is a number that JPY cannot hold. Change it first"
    },
    {
      name: "the rate of a project in the trash",
      project: { hourlyRateCents: 4950, deletedAt: DELETED_AT },
      task: {},
      message:
        "The hourly rate of project Website is a number that JPY cannot hold. Restore the project from the trash and change it first"
    },
    {
      name: "the rate of a task",
      project: {},
      task: { hourlyRateCents: 4950 },
      message:
        "The hourly rate of task Layout in project Website is a number that JPY cannot hold. Change it first"
    },
    {
      name: "the rate of a task in the trash",
      project: {},
      task: { hourlyRateCents: 4950, deletedAt: DELETED_AT },
      message:
        "The hourly rate of task Layout in project Website is a number that JPY cannot hold. Restore the task from the trash and change it first"
    }
  ])("is refused and changes nothing when $name is 49.50", async ({ project, task, message }) => {
    const client = await makeClient({ currency: "EUR" })
    const convertible = await makeProject({ clientId: client.id, budgetCents: 150_000 })
    const refused = await makeProject({ clientId: client.id, name: "Website", ...project })
    const storedTask = await makeTask({ projectId: refused.id, title: "Layout", ...task })

    const result = await saveCurrency(client.id, "JPY")
    const stored = await database.select().from(projects)

    expect(result).toEqual({ error: message })
    expect(await database.select().from(clients)).toEqual([client])
    expect(stored).toHaveLength(2)
    expect(stored).toEqual(expect.arrayContaining([convertible, refused]))
    expect(await database.select().from(tasks)).toEqual([storedTask])
    expect(await readAuditEntries()).toEqual([])
    expect(mocks.emit).not.toHaveBeenCalled()
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // The entries before the last one are stored by then: the client's, and those of the first project
  // and its task.
  test("changes nothing when its last audit entry cannot be written", async () => {
    const client = await makeClient({ currency: "EUR" })
    const shared = { clientId: client.id, budgetCents: 150_000, hourlyRateCents: 5000 }
    const storedProjects = [await makeProject(shared), await makeProject(shared)]
    const storedTasks = [
      await makeTask({ projectId: storedProjects[0]?.id, hourlyRateCents: 4500 }),
      await makeTask({ projectId: storedProjects[1]?.id, hourlyRateCents: 4500 })
    ]

    refuseAuditEntry(5)

    const result = await saveCurrency(client.id, "JPY")
    const projectRows = await database.select().from(projects)
    const taskRows = await database.select().from(tasks)

    expect(result).toEqual({ error: "Failed to update client" })
    expect(await database.select().from(clients)).toEqual([client])
    expect(projectRows).toHaveLength(2)
    expect(projectRows).toEqual(expect.arrayContaining(storedProjects))
    expect(taskRows).toHaveLength(2)
    expect(taskRows).toEqual(expect.arrayContaining(storedTasks))
    expect(await readAuditEntries()).toEqual([])
    expect(mocks.emit).not.toHaveBeenCalled()
  })
})

describe("changing the currency of a client while its projects are written", () => {
  // The table lock stops the timer at its insert, with its other locks taken.
  test("leaves the project of a timer that was started first", async () => {
    const client = await makeClient({ currency: "EUR" })
    const project = await makeProject({ clientId: client.id, hourlyRateCents: 5000 })
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${timeEntries} in share mode`)
    )
    const starting = start(project.id)
    let changing: ReturnType<typeof saveCurrency> | undefined

    try {
      await waitForBlockedConnections(1)

      changing = saveCurrency(client.id, "JPY")

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await starting)).toBe(true)
    expect(await changing).toEqual({
      data: { client: expect.objectContaining({ currency: "JPY" }) }
    })

    const [entry] = await database.select().from(timeEntries)

    expect(entry?.hourlyRateSnapshotCents).toBe(5000)
    expect(await readProjects()).toMatchObject([{ currency: "EUR", hourlyRateCents: 5000 }])
  })

  // The table lock stops the change at its first audit entry, with the client held.
  test("starts a timer that came second at the rate in the new currency", async () => {
    const client = await makeClient({ currency: "EUR" })
    const project = await makeProject({ clientId: client.id, hourlyRateCents: 5000 })
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${auditLogs} in share mode`)
    )
    const changing = saveCurrency(client.id, "JPY")
    let starting: ReturnType<typeof start> | undefined

    try {
      await waitForBlockedConnections(1)

      starting = start(project.id)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await changing)).toBe(true)
    expect(await starting).toEqual({ data: { id: expect.any(String) } })

    const [entry] = await database.select().from(timeEntries)

    expect(entry?.hourlyRateSnapshotCents).toBe(50)
    expect(await readProjects()).toMatchObject([{ currency: "JPY", hourlyRateCents: 50 }])
  })

  // The row lock keeps both saves from writing the client. If both could read it first, each would
  // then wait for the other.
  test("keeps a client and its project in one currency when it is saved twice at once", async () => {
    const client = await makeClient({ currency: "EUR" })

    await makeProject({ clientId: client.id, budgetCents: 150_000 })

    const gate = await holdTransaction((transaction) =>
      transaction.select().from(clients).for("share")
    )
    const saves = [saveCurrency(client.id, "JPY"), saveCurrency(client.id, "USD")]

    try {
      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    for (const result of await Promise.all(saves)) expect("data" in result).toBe(true)

    const [stored] = await database.select().from(clients)
    const [project] = await readProjects()

    expect([
      { client: "JPY", project: "JPY", budgetCents: 1500 },
      { client: "USD", project: "USD", budgetCents: 150_000 }
    ]).toContainEqual({
      client: stored?.currency,
      project: project?.currency,
      budgetCents: project?.budgetCents
    })
  })

  // The table lock stops each at its first audit entry, a new project once it is stored.
  test("moves a project that was being created first", async () => {
    const client = await makeClient({ currency: "EUR" })
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${auditLogs} in share mode`)
    )
    const creating = create(client.id, "1500.00")
    let changing: ReturnType<typeof saveCurrency> | undefined

    try {
      await waitForBlockedConnections(1)

      changing = saveCurrency(client.id, "JPY")

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    await changing

    expect("data" in (await creating)).toBe(true)
    expect(await readProjects()).toMatchObject([{ currency: "JPY", budgetCents: 1500 }])
  })

  test("creates a project that came second in the new currency", async () => {
    const client = await makeClient({ currency: "EUR" })
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${auditLogs} in share mode`)
    )
    const changing = saveCurrency(client.id, "JPY")
    let creating: ReturnType<typeof create> | undefined

    try {
      await waitForBlockedConnections(1)

      creating = create(client.id, "1500")

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    await changing

    expect(await creating).toEqual({
      data: { project: expect.objectContaining({ currency: "JPY", budget: "1500" }) }
    })
    expect(await database.select().from(clients).where(eq(clients.id, client.id))).toMatchObject([
      { currency: "JPY" }
    ])
  })
})
