import { and, asc, eq, isNull } from "drizzle-orm"

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, tasks } from "@/database/schema"

import { makeClient, makeProject, makeTask, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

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
  getCurrentRole: mocks.getCurrentRole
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

const ownerId = "00000000-0000-4000-8000-000000000a01"
const ownerSessionId = "session-tasks-owner"
const ownerEmail = "owner-tasks@example.com"

async function listColumn(projectId: string) {
  return database
    .select({ id: tasks.id, position: tasks.position })
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), isNull(tasks.deletedAt)))
    .orderBy(asc(tasks.position), asc(tasks.createdAt))
}

function taskInput(overrides?: Record<string, unknown>) {
  return {
    title: "Draft the brief",
    description: "",
    status: "todo",
    priority: "normal",
    dueDate: "",
    hourlyRate: "",
    ...overrides
  }
}

describe("task mutations", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })

    mocks.headers.mockResolvedValue(
      new Headers({
        "user-agent": "Vitest",
        "x-forwarded-for": "203.0.113.50, 198.51.100.2"
      })
    )
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  afterEach(() => {
    mocks.auditInsertFailure.mockReset()
  })

  test("creates a task with a sparse starting position and integer-cent rate", async () => {
    const { createTask } = await import("../mutations")

    const project = await makeProject()

    const result = await createTask({
      projectId: project.id,
      title: "Draft the brief",
      description: "Outline the work",
      status: "todo",
      priority: "high",
      dueDate: "2026-03-01",
      hourlyRate: "90.50"
    })
    const [taskRow] = await database.select().from(tasks)
    const auditRows = await database.select().from(auditLogs)

    expect("data" in result).toBe(true)
    expect(taskRow).toEqual(
      expect.objectContaining({
        title: "Draft the brief",
        status: "todo",
        priority: "high",
        position: 1000,
        hourlyRateCents: 9050,
        deletedAt: null
      })
    )
    expect(auditRows[0]?.event).toBe("task.created")
    expect(auditRows[0]?.targetEntityType).toBe("task")
    expect(auditRows[0]).toMatchObject({
      actorType: "user",
      actorId: ownerId,
      sessionId: ownerSessionId,
      actorRoles: ["owner"]
    })
    expect(mocks.emit).toHaveBeenCalledWith("task.created", {
      taskId: taskRow?.id,
      projectId: project.id,
      userId: ownerId
    })
  })

  test("refuses a new task on a project in the trash", async () => {
    const { createTask } = await import("../mutations")

    const project = await makeProject({ deletedAt: new Date("2026-08-01T00:00:00.000Z") })

    const result = await createTask({ ...taskInput(), projectId: project.id })

    expect(result).toEqual({ error: "Project not found" })
    expect(await database.select().from(tasks)).toEqual([])
  })

  test("changes no task when its audit entry cannot be written", async () => {
    const { createTask, updateTask } = await import("../mutations")

    const task = await makeTask()

    mocks.auditInsertFailure.mockImplementation(() => {
      throw new Error("audit insert refused")
    })

    const results = [
      await createTask({ ...taskInput(), projectId: task.projectId }),
      await updateTask({ ...taskInput(), id: task.id })
    ]

    expect(results).toEqual([
      { error: "Failed to create task" },
      { error: "Failed to update task" }
    ])
    expect(await database.select().from(tasks)).toEqual([task])
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  test("appends new tasks within a status column at increasing positions", async () => {
    const { createTask } = await import("../mutations")

    const project = await makeProject()

    await createTask({
      projectId: project.id,
      title: "First",
      description: "",
      status: "todo",
      priority: "normal",
      dueDate: "",
      hourlyRate: ""
    })
    await createTask({
      projectId: project.id,
      title: "Second",
      description: "",
      status: "todo",
      priority: "normal",
      dueDate: "",
      hourlyRate: ""
    })

    const column = await listColumn(project.id)

    expect(column.map((task) => task.position)).toEqual([1000, 2000])
  })

  // Neither the currency of the client nor the one a payload claims is the project's.
  test.each([
    { currency: "JPY", typed: "500" },
    { currency: "KWD", typed: "1.250" }
  ])(
    "reads the rate $typed in $currency, the currency of the project",
    async ({ currency, typed }) => {
      const { createTask, updateTask } = await import("../mutations")

      const client = await makeClient({ currency: "EUR" })
      const project = await makeProject({ clientId: client.id, currency })
      const input = taskInput({ currency: "EUR", hourlyRate: typed })

      const created = await createTask({ ...input, projectId: project.id })

      if ("error" in created) throw new Error(created.error)

      const saved = await updateTask({ ...input, id: created.data.task.id })
      const [taskRow] = await database.select().from(tasks)

      expect(created.data.task.hourlyRate).toBe(typed)
      expect(saved).toEqual(created)
      expect(taskRow?.hourlyRateCents).toBe(toStoredAmount(typed, currency))
    }
  )

  const refusedRates = [
    { currency: "EUR", rate: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "JPY", rate: "12.34", message: "Amounts in JPY cannot have decimals" },
    { currency: "EUR", rate: "90071992547409.92", message: "This amount is too large" }
  ]

  test.each(refusedRates)(
    "refuses a new task at $rate $currency and stores nothing",
    async ({ currency, rate, message }) => {
      const { createTask } = await import("../mutations")

      const project = await makeProject({ currency })

      const result = await createTask({
        ...taskInput({ currency: "KWD", hourlyRate: rate }),
        projectId: project.id
      })

      expect(result).toEqual({ error: message })
      expect(await database.select().from(tasks)).toEqual([])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.emit).not.toHaveBeenCalled()
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test.each(refusedRates)(
    "keeps a task as it was when its rate is saved as $rate $currency",
    async ({ currency, rate, message }) => {
      const { updateTask } = await import("../mutations")

      const project = await makeProject({ currency })
      const task = await makeTask({ projectId: project.id, hourlyRateCents: 9000 })

      const result = await updateTask({
        ...taskInput({ currency: "KWD", hourlyRate: rate }),
        id: task.id
      })

      expect(result).toEqual({ error: message })
      expect(await database.select().from(tasks)).toEqual([task])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test("clears the rate of a task whose rate is left empty", async () => {
    const { updateTask } = await import("../mutations")

    const task = await makeTask({ hourlyRateCents: 9000 })

    const result = await updateTask({ ...taskInput(), id: task.id })
    const [taskRow] = await database.select().from(tasks)

    expect("data" in result).toBe(true)
    expect(taskRow?.hourlyRateCents).toBeNull()
  })

  test("marks a task done and records the completion time", async () => {
    const { updateTaskStatus } = await import("../mutations")

    const task = await makeTask({ status: "in_progress" })

    const result = await updateTaskStatus({ id: task.id, status: "done" })
    const [taskRow] = await database.select().from(tasks).where(eq(tasks.id, task.id))

    expect("data" in result).toBe(true)
    expect(taskRow?.status).toBe("done")
    expect(taskRow?.completedAt).toBeInstanceOf(Date)
    expect(mocks.emit).toHaveBeenCalledWith("task.status_changed", {
      taskId: task.id,
      projectId: task.projectId,
      userId: ownerId,
      from: "in_progress",
      to: "done"
    })
  })

  test("rejects a no-op status change", async () => {
    const { updateTaskStatus } = await import("../mutations")

    const task = await makeTask({ status: "todo" })

    const result = await updateTaskStatus({ id: task.id, status: "todo" })

    expect(result).toEqual({ error: "That status change is not allowed" })
  })

  test("reorders within a column using the integer midpoint when a gap exists", async () => {
    const { reorderTask } = await import("../mutations")

    const project = await makeProject()
    const first = await makeTask({ projectId: project.id, status: "todo", position: 1000 })
    const second = await makeTask({ projectId: project.id, status: "todo", position: 2000 })
    const third = await makeTask({ projectId: project.id, status: "todo", position: 3000 })

    await reorderTask({ id: third.id, toIndex: 0 })

    const column = await listColumn(project.id)

    expect(column.map((task) => task.id)).toEqual([third.id, first.id, second.id])
  })

  test("repacks the column when adjacent positions leave no integer gap", async () => {
    const { reorderTask } = await import("../mutations")

    const project = await makeProject()
    const first = await makeTask({ projectId: project.id, status: "todo", position: 1 })
    const second = await makeTask({ projectId: project.id, status: "todo", position: 2 })
    const third = await makeTask({ projectId: project.id, status: "todo", position: 3 })

    await reorderTask({ id: third.id, toIndex: 1 })

    const column = await listColumn(project.id)

    expect(column).toEqual([
      { id: first.id, position: 1000 },
      { id: third.id, position: 2000 },
      { id: second.id, position: 3000 }
    ])
  })

  test("soft deletes a task and hides it from the project board", async () => {
    const { softDeleteTask } = await import("../mutations")
    const { listTasksByProject } = await import("../queries")

    const task = await makeTask({ title: "Doomed" })

    const result = await softDeleteTask({ id: task.id })
    const remaining = await listTasksByProject(task.projectId)

    expect(result).toEqual({ data: { id: task.id } })
    expect(remaining).toHaveLength(0)
    expect(mocks.emit).toHaveBeenCalledWith("task.deleted", {
      taskId: task.id,
      projectId: task.projectId,
      userId: ownerId
    })
  })

  test("prevents assistants from deleting tasks", async () => {
    const { softDeleteTask } = await import("../mutations")

    const task = await makeTask({ title: "Protected" })
    mocks.getCurrentRole.mockResolvedValueOnce("assistant")

    const result = await softDeleteTask({ id: task.id })
    const remaining = await database.select().from(tasks).where(isNull(tasks.deletedAt))

    expect(result).toEqual({ error: "You do not have permission to do that" })
    expect(remaining).toHaveLength(1)
  })
})
