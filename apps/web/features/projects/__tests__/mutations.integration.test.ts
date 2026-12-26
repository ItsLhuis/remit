import { eq, isNull } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, clients, projects, settings } from "@/database/schema"

import {
  makeClient,
  makeContract,
  makeExpense,
  makeInvoice,
  makeProject,
  makeProposal,
  makeRecurringInvoice,
  makeSettings,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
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
  getCurrentRole: mocks.getCurrentRole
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

const ownerId = "00000000-0000-4000-8000-000000000901"
const ownerSessionId = "session-projects-owner"
const ownerEmail = "owner-projects@example.com"

function projectInput(clientId: string, overrides?: Record<string, unknown>) {
  return {
    clientId,
    name: "Website redesign",
    budget: "",
    hourlyRate: "",
    startDate: "",
    endDate: "",
    description: "",
    ...overrides
  }
}

describe("project mutations", () => {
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

  test("creates a project with the client currency and integer-cent budget", async () => {
    const { createProject } = await import("../mutations")

    const client = await makeClient({ currency: "USD", email: "create@example.com" })

    const result = await createProject({
      clientId: client.id,
      currency: "GBP",
      name: "Website redesign",
      budget: "1500.00",
      hourlyRate: "90",
      startDate: "2026-01-01",
      endDate: "2026-06-01",
      description: "Full rebuild",
      status: "active"
    })
    const [projectRow] = await database.select().from(projects)
    const auditRows = await database.select().from(auditLogs)

    expect(result).toEqual({
      data: { project: expect.objectContaining({ name: "Website redesign", budget: "1500.00" }) }
    })
    expect(projectRow).toEqual(
      expect.objectContaining({
        name: "Website redesign",
        status: "active",
        currency: "USD",
        budgetCents: 150000,
        hourlyRateCents: 9000,
        deletedAt: null
      })
    )
    expect(auditRows[0]?.event).toBe("project.created")
    expect(auditRows[0]?.targetEntityType).toBe("project")
    expect(auditRows[0]).toMatchObject({
      actorType: "user",
      actorId: ownerId,
      sessionId: ownerSessionId,
      actorRoles: ["owner"]
    })
    expect(mocks.emit).toHaveBeenCalledWith("project.created", {
      projectId: projectRow?.id,
      userId: ownerId
    })
  })

  test("creates a project in the default currency for a client that has none", async () => {
    const { createProject } = await import("../mutations")

    await makeSettings({ defaultCurrency: "USD" })
    const client = await makeClient({ currency: null })

    const result = await createProject({
      clientId: client.id,
      name: "Website redesign",
      budget: "1500.00",
      hourlyRate: "",
      startDate: "",
      endDate: "",
      description: "",
      status: "active"
    })

    await database.update(settings).set({ defaultCurrency: "GBP" })

    const [projectRow] = await database.select().from(projects)

    expect(projectRow).toMatchObject({ budgetCents: 150000, currency: "USD" })
    expect(result).toEqual({
      data: { project: expect.objectContaining({ budget: "1500.00", currency: "USD" }) }
    })
  })

  test("keeps a project's currency when its client's has changed since", async () => {
    const { updateProject } = await import("../mutations")

    const client = await makeClient({ currency: "EUR", email: "update@example.com" })
    const project = await makeProject({ clientId: client.id, name: "Old name", currency: "EUR" })

    await database.update(clients).set({ currency: "USD" })

    const result = await updateProject({
      id: project.id,
      clientId: client.id,
      currency: "GBP",
      name: "New name",
      budget: "2000",
      hourlyRate: "",
      startDate: "",
      endDate: "",
      description: ""
    })
    const [projectRow] = await database.select().from(projects).where(eq(projects.id, project.id))

    expect(projectRow).toMatchObject({ name: "New name", budgetCents: 200000, currency: "EUR" })
    expect(result).toEqual({ data: { project: expect.objectContaining({ currency: "EUR" }) } })
  })

  test("takes the client's currency when that currency has been withdrawn", async () => {
    const { createProject, updateProject } = await import("../mutations")

    const client = await makeClient({ currency: "BGN" })
    const input = {
      clientId: client.id,
      name: "Website redesign",
      budget: "",
      hourlyRate: "",
      startDate: "",
      endDate: "",
      description: "",
      status: "active"
    }

    const created = await createProject(input)

    if ("error" in created) throw new Error(created.error)

    const updated = await updateProject({ ...input, id: created.data.project.id, name: "Renamed" })
    const [projectRow] = await database.select().from(projects)

    expect("data" in updated).toBe(true)
    expect(projectRow).toMatchObject({ name: "Renamed", currency: "BGN" })
  })

  test("refuses to move a project with financial records to another client", async () => {
    const { updateProject } = await import("../mutations")

    const client = await makeClient({ email: "owner-of-project@example.com" })
    const otherClient = await makeClient({ email: "poacher@example.com" })
    const project = await makeProject({ clientId: client.id, name: "Booked" })

    await makeInvoice({ projectId: project.id })

    const result = await updateProject({
      id: project.id,
      clientId: otherClient.id,
      name: "Booked",
      budget: "",
      hourlyRate: "",
      startDate: "",
      endDate: "",
      description: ""
    })

    // The action's translated message, never the `fk_invoices_project_client` violation the write
    // would have raised one statement later.
    expect(result).toEqual({
      error:
        "This project already has invoices, expenses, contracts, recurring schedules, or proposals, so it cannot be moved to another client"
    })

    const [projectRow] = await database.select().from(projects).where(eq(projects.id, project.id))

    expect(projectRow?.clientId).toBe(client.id)
  })

  test.each([
    { name: "an invoice", makeRecord: makeInvoice },
    { name: "an expense", makeRecord: makeExpense },
    { name: "a contract", makeRecord: makeContract },
    { name: "a recurring schedule", makeRecord: makeRecurringInvoice },
    { name: "a proposal", makeRecord: makeProposal }
  ])("refuses to move a project named by $name in the trash", async ({ makeRecord }) => {
    const { updateProject } = await import("../mutations")

    const client = await makeClient({ currency: "EUR" })
    const otherClient = await makeClient({ currency: "EUR" })
    const project = await makeProject({ clientId: client.id, currency: "EUR" })

    await makeRecord({ projectId: project.id, deletedAt: new Date("2026-08-05T09:00:00.000Z") })

    const result = await updateProject({ ...projectInput(otherClient.id), id: project.id })

    expect(result).toEqual({
      error:
        "This project already has invoices, expenses, contracts, recurring schedules, or proposals, so it cannot be moved to another client"
    })
    expect(await database.select().from(projects)).toEqual([project])
  })

  test("moves a project with no financial records to another client and its currency", async () => {
    const { updateProject } = await import("../mutations")

    const client = await makeClient({ email: "before@example.com" })
    const otherClient = await makeClient({ currency: "USD", email: "after@example.com" })
    const project = await makeProject({ clientId: client.id, name: "Unbooked", currency: "EUR" })

    const result = await updateProject({
      id: project.id,
      clientId: otherClient.id,
      currency: "EUR",
      name: "Unbooked",
      budget: "750.00",
      hourlyRate: "",
      startDate: "",
      endDate: "",
      description: ""
    })

    expect("data" in result).toBe(true)

    const [projectRow] = await database.select().from(projects).where(eq(projects.id, project.id))

    expect(projectRow).toMatchObject({
      clientId: otherClient.id,
      budgetCents: 75000,
      currency: "USD"
    })
  })

  // The form sends the currency it shows. Each payload below names another one, which would read
  // the amount differently or accept what the project cannot store.
  test.each([
    { currency: "JPY", claimed: "EUR", typed: "500" },
    { currency: "KWD", claimed: "EUR", typed: "1.250" }
  ])(
    "reads the budget and the rate of a project as $currency when its form claims $claimed",
    async ({ currency, claimed, typed }) => {
      const { createProject, updateProject } = await import("../mutations")

      const client = await makeClient({ currency })
      const input = projectInput(client.id, {
        currency: claimed,
        budget: typed,
        hourlyRate: typed
      })

      const created = await createProject(input)

      if ("error" in created) throw new Error(created.error)

      await database.update(clients).set({ currency: "EUR" })

      const saved = await updateProject({ ...input, id: created.data.project.id })
      const [projectRow] = await database.select().from(projects)

      expect(created.data.project).toMatchObject({ currency, budget: typed, hourlyRate: typed })
      expect(saved).toEqual(created)
      expect(projectRow).toMatchObject({
        currency,
        budgetCents: toStoredAmount(typed, currency),
        hourlyRateCents: toStoredAmount(typed, currency)
      })
    }
  )

  const refusedAmounts = [
    { currency: "EUR", amount: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "JPY", amount: "12.34", message: "Amounts in JPY cannot have decimals" },
    { currency: "EUR", amount: "90071992547409.92", message: "This amount is too large" }
  ].flatMap((refused) => [
    { ...refused, field: "budget" },
    { ...refused, field: "hourlyRate" }
  ])

  test.each(refusedAmounts)(
    "refuses a new project whose $field is $amount $currency and stores nothing",
    async ({ currency, amount, message, field }) => {
      const { createProject } = await import("../mutations")

      const client = await makeClient({ currency })

      const result = await createProject(
        projectInput(client.id, { currency: "KWD", [field]: amount })
      )

      expect(result).toEqual({ error: message })
      expect(await database.select().from(projects)).toEqual([])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.emit).not.toHaveBeenCalled()
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test.each(refusedAmounts)(
    "keeps a project as it was when its $field is saved as $amount $currency",
    async ({ currency, amount, message, field }) => {
      const { updateProject } = await import("../mutations")

      const project = await makeProject({ currency, budgetCents: 150_000, hourlyRateCents: 9000 })

      const result = await updateProject({
        ...projectInput(project.clientId, { currency: "KWD", [field]: amount }),
        id: project.id
      })

      expect(result).toEqual({ error: message })
      expect(await database.select().from(projects)).toEqual([project])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test("reads the amounts of a moved project in the currency of its new client", async () => {
    const { updateProject } = await import("../mutations")

    const project = await makeProject({ currency: "EUR", budgetCents: 75_000 })
    const newClient = await makeClient({ currency: "JPY", email: "yen@example.com" })
    const input = { ...projectInput(newClient.id, { currency: "EUR" }), id: project.id }

    const refused = await updateProject({ ...input, budget: "750.00" })

    expect(refused).toEqual({ error: "Amounts in JPY cannot have decimals" })
    expect(await database.select().from(projects)).toEqual([project])

    const moved = await updateProject({ ...input, budget: "750" })

    expect(moved).toEqual({
      data: { project: expect.objectContaining({ currency: "JPY", budget: "750" }) }
    })
  })

  test("advances a project through an allowed status transition", async () => {
    const { updateProjectStatus } = await import("../mutations")

    const project = await makeProject({ status: "active" })

    const result = await updateProjectStatus({ id: project.id, status: "on_hold" })
    const [projectRow] = await database.select().from(projects).where(eq(projects.id, project.id))

    expect("data" in result).toBe(true)
    expect(projectRow?.status).toBe("on_hold")
    expect(mocks.emit).toHaveBeenCalledWith("project.status_changed", {
      projectId: project.id,
      userId: ownerId,
      from: "active",
      to: "on_hold"
    })
  })

  test("rejects a status transition that the state machine disallows", async () => {
    const { updateProjectStatus } = await import("../mutations")

    const project = await makeProject({ status: "completed" })

    const result = await updateProjectStatus({ id: project.id, status: "active" })
    const [projectRow] = await database.select().from(projects).where(eq(projects.id, project.id))

    expect(result).toEqual({ error: "That status change is not allowed" })
    expect(projectRow?.status).toBe("completed")
    expect(mocks.emit).not.toHaveBeenCalledWith("project.status_changed", expect.anything())
  })

  test("soft deletes a project and hides it from normal list queries", async () => {
    const { softDeleteProject } = await import("../mutations")
    const { listProjects } = await import("../queries")
    const { parseProjectListQuery } = await import("../schemas")

    const project = await makeProject({ name: "Doomed" })

    const result = await softDeleteProject({ id: project.id })
    const activeRows = await database.select().from(projects).where(isNull(projects.deletedAt))
    const list = await listProjects(parseProjectListQuery({}))

    expect(result).toEqual({ data: { id: project.id } })
    expect(activeRows).toHaveLength(0)
    expect(list.rows).toHaveLength(0)
    expect(mocks.emit).toHaveBeenCalledWith("project.deleted", {
      projectId: project.id,
      userId: ownerId
    })
  })

  test("prevents assistants from deleting projects", async () => {
    const { softDeleteProject } = await import("../mutations")

    const project = await makeProject({ name: "Protected" })
    mocks.getCurrentRole.mockResolvedValueOnce("assistant")

    const result = await softDeleteProject({ id: project.id })
    const activeRows = await database.select().from(projects).where(isNull(projects.deletedAt))

    expect(result).toEqual({ error: "You do not have permission to do that" })
    expect(activeRows).toHaveLength(1)
  })
})
