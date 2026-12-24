import { asc, eq } from "drizzle-orm"

import { beforeEach, expect, test, vi } from "vitest"

import { auditLogs, recurringInvoices } from "@/database/schema"

import { makeClient, makeRecurringInvoice, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn()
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
  getCurrentRole: mocks.getCurrentRole
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const userId = "00000000-0000-4000-8000-000000000f01"
const sessionId = "session-recurringInvoices-user"

function makeScheduleInput(overrides: Record<string, unknown>) {
  return {
    name: "Monthly retainer",
    projectId: "",
    templateId: "",
    cadence: "monthly",
    cadenceDay: "5",
    nextRunAt: "2026-09-05",
    endCondition: "never",
    endAfterCount: "",
    endByDate: "",
    autoSend: false,
    currency: "EUR",
    includedHours: "",
    overageRate: "",
    notes: "",
    lineItems: [
      {
        description: "Retainer",
        unit: "",
        quantity: "1",
        unitPrice: "1500.00",
        taxRateId: "",
        discountKind: "none",
        discountPercentage: "",
        discountAmount: ""
      }
    ],
    ...overrides
  }
}

beforeEach(async () => {
  vi.clearAllMocks()

  await makeUser({ id: userId, email: "owner-recurring@example.com" })

  mocks.headers.mockResolvedValue(
    new Headers({ "user-agent": "Vitest", "x-forwarded-for": "203.0.113.50" })
  )
  mocks.getSession.mockResolvedValue({ session: { id: sessionId }, user: { id: userId } })
  mocks.getCurrentRole.mockResolvedValue("owner")
})

test("audits a schedule's pause and deletion as the signed-in user and their session", async () => {
  const { pauseRecurringInvoice, softDeleteRecurringInvoice } = await import("../mutations")

  const schedule = await makeRecurringInvoice({ status: "active" })

  await pauseRecurringInvoice({ id: schedule.id })
  await softDeleteRecurringInvoice({ id: schedule.id })

  const entries = await database.select().from(auditLogs).orderBy(asc(auditLogs.seq))
  const principal = {
    actorType: "user",
    actorId: userId,
    sessionId,
    actorRoles: ["owner"],
    authMethod: null,
    targetEntityType: "recurring_invoice",
    targetEntityId: schedule.id,
    ipAddress: "203.0.113.50"
  }

  expect(entries).toEqual([
    expect.objectContaining({
      event: "recurring_invoice.paused",
      ...principal,
      metadata: { clientId: schedule.clientId, from: "active", to: "paused" }
    }),
    expect.objectContaining({ event: "recurring_invoice.deleted", ...principal })
  ])
})

test("records the role the schedule was paused under", async () => {
  const { pauseRecurringInvoice } = await import("../mutations")

  mocks.getCurrentRole.mockResolvedValue("assistant")

  const schedule = await makeRecurringInvoice({ status: "active" })

  await pauseRecurringInvoice({ id: schedule.id })

  const [stored] = await database
    .select()
    .from(recurringInvoices)
    .where(eq(recurringInvoices.id, schedule.id))
  const [entry] = await database.select().from(auditLogs)

  expect(stored?.status).toBe("paused")
  expect(entry).toMatchObject({ actorRoles: ["assistant"], sessionId })
})

test.each([
  ["BGN", "BGN is not available, select another currency"],
  ["XAU", "Select a currency"],
  ["ZZZ", "Select a currency"]
])("refuses a new schedule in %s", async (currency, message) => {
  const { createRecurringInvoice } = await import("../mutations")

  const client = await makeClient()

  const result = await createRecurringInvoice(makeScheduleInput({ clientId: client.id, currency }))

  expect(result).toEqual({ error: message })
  expect(await database.select().from(recurringInvoices)).toEqual([])
})

test("saves a schedule whose currency was withdrawn without changing its currency", async () => {
  const { updateRecurringInvoice } = await import("../mutations")

  const schedule = await makeRecurringInvoice({ currency: "BGN" })

  const result = await updateRecurringInvoice({
    id: schedule.id,
    ...makeScheduleInput({ clientId: schedule.clientId, currency: "BGN", name: "Renamed" })
  })
  const [stored] = await database.select().from(recurringInvoices)

  expect("data" in result).toBe(true)
  expect(stored).toMatchObject({ currency: "BGN", name: "Renamed" })
})

test.each([
  ["EUR", "BGN"],
  ["BGN", "EEK"]
])("refuses to move a schedule from %s to %s", async (held, currency) => {
  const { updateRecurringInvoice } = await import("../mutations")

  const schedule = await makeRecurringInvoice({ currency: held })

  const result = await updateRecurringInvoice({
    id: schedule.id,
    ...makeScheduleInput({ clientId: schedule.clientId, currency })
  })
  const [stored] = await database.select().from(recurringInvoices)

  expect(result).toEqual({ error: `${currency} is not available, select another currency` })
  expect(stored?.currency).toBe(held)
})
