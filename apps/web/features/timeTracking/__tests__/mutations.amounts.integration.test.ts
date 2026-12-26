import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, projects, timeEntries } from "@/database/schema"
import { StoredAmountError } from "@/database/storedAmount"

import { makeClient, makeProject, makeSettings, makeTimeEntry, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { storeUnreadableAmount } from "@/tests/integration/unreadableAmounts"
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

const ownerId = "00000000-0000-4000-8000-000000000b41"
const ownerSessionId = "session-time-rates-owner"
const ownerEmail = "owner-time-rates@example.com"

const INCONVERTIBLE = {
  error:
    "The hourly rate this project inherits has more decimals than JPY takes. Set a rate on the project"
}

function timerInput(projectId: string, overrides?: Record<string, unknown>) {
  return {
    projectId,
    taskId: "",
    description: "Kickoff",
    billable: true,
    hourlyRate: "",
    ...overrides
  }
}

function manualInput(projectId: string, overrides?: Record<string, unknown>) {
  return {
    ...timerInput(projectId, overrides),
    startedAt: "2026-08-05T09:00:00.000Z",
    endedAt: "2026-08-05T10:30:00.000Z"
  }
}

describe("the rate typed on a time entry", () => {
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

  // Neither the currency of the client nor the one a payload claims is the project's.
  test.each([
    { currency: "JPY", typed: "500" },
    { currency: "KWD", typed: "1.250" }
  ])(
    "reads the rate $typed in $currency, the currency of the project",
    async ({ currency, typed }) => {
      const { createManualTimeEntry, startTimer, updateTimeEntry } = await import("../mutations")

      const client = await makeClient({ currency: "EUR" })
      const project = await makeProject({ clientId: client.id, currency })
      const overrides = { currency: "EUR", hourlyRate: typed }

      const created = await createManualTimeEntry(manualInput(project.id, overrides))

      if ("error" in created) throw new Error(created.error)

      const saved = await updateTimeEntry({
        ...manualInput(project.id, overrides),
        id: created.data.entry.id
      })
      const started = await startTimer(timerInput(project.id, overrides))
      const rows = await database.select().from(timeEntries)
      const stored = toStoredAmount(typed, currency)

      expect(created.data.entry.hourlyRate).toBe(typed)
      expect(saved).toEqual(created)
      expect("data" in started).toBe(true)
      expect(rows).toHaveLength(2)
      expect(rows).toEqual(
        rows.map(() =>
          expect.objectContaining({
            hourlyRateOverrideCents: stored,
            hourlyRateSnapshotCents: stored
          })
        )
      )
    }
  )

  // Without its own rate an entry takes the next one down the ladder, so a rate read as none would
  // log the time at 30.00.
  test.each([
    { currency: "EUR", rate: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "JPY", rate: "12.34", message: "Amounts in JPY cannot have decimals" },
    { currency: "EUR", rate: "90071992547409.92", message: "This amount is too large" }
  ])(
    "refuses time at $rate $currency instead of taking the rate of the project",
    async ({ currency, rate, message }) => {
      const { createManualTimeEntry, startTimer, updateTimeEntry } = await import("../mutations")

      const project = await makeProject({ currency, hourlyRateCents: 3000 })
      const entry = await makeTimeEntry({ projectId: project.id })
      const overrides = { currency: "KWD", hourlyRate: rate }

      const results = [
        await createManualTimeEntry(manualInput(project.id, overrides)),
        await updateTimeEntry({ ...manualInput(project.id, overrides), id: entry.id }),
        await startTimer(timerInput(project.id, overrides))
      ]

      expect(results).toEqual([{ error: message }, { error: message }, { error: message }])
      expect(await database.select().from(timeEntries)).toEqual([entry])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test("logs a fault, and does not ask for a lower rate, when the project's cannot be read", async () => {
    const { createManualTimeEntry } = await import("../mutations")

    const project = await makeProject()

    await storeUnreadableAmount(projects.hourlyRateCents, project.id)

    const result = await createManualTimeEntry(manualInput(project.id))

    expect(result).toEqual({ error: "Failed to save the time entry" })
    expect(await database.select().from(timeEntries)).toEqual([])
    expect(mocks.loggerError).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "createManualTimeEntry",
        err: expect.any(StoredAmountError)
      }),
      "Time entry action failed"
    )
  })

  // Each of these rates is 50.00 in EUR, and the project has none of its own. The default rate is
  // another one where the client's should win, so a rate that was skipped shows.
  test.each([
    {
      rung: "its client",
      defaultRate: "20.00",
      client: { currency: "EUR", defaultHourlyRateCents: toStoredAmount("50.00", "EUR") }
    },
    {
      rung: "a client that follows the default currency",
      defaultRate: "20.00",
      client: { currency: null, defaultHourlyRateCents: toStoredAmount("50.00", "EUR") }
    },
    {
      rung: "the instance",
      defaultRate: "50.00",
      client: { currency: "KWD", defaultHourlyRateCents: null }
    }
  ])(
    "logs time on a project in JPY at 50 when the rate of $rung is 50.00 in EUR",
    async ({ defaultRate, client: clientValues }) => {
      const { createManualTimeEntry, startTimer, updateTimeEntry } = await import("../mutations")

      await makeSettings({
        defaultCurrency: "EUR",
        defaultHourlyRateCents: toStoredAmount(defaultRate, "EUR")
      })

      const client = await makeClient(clientValues)
      const project = await makeProject({ clientId: client.id, currency: "JPY" })
      const entry = await makeTimeEntry({ projectId: project.id, hourlyRateSnapshotCents: 0 })

      const results = [
        await createManualTimeEntry(manualInput(project.id)),
        await updateTimeEntry({ ...manualInput(project.id), id: entry.id }),
        await startTimer(timerInput(project.id))
      ]
      const rows = await database.select().from(timeEntries)

      expect(results.every((result) => "data" in result)).toBe(true)
      expect(rows.map((row) => row.hourlyRateSnapshotCents)).toEqual([
        toStoredAmount("50", "JPY"),
        toStoredAmount("50", "JPY"),
        toStoredAmount("50", "JPY")
      ])
      expect(rows.map((row) => row.hourlyRateOverrideCents)).toEqual([null, null, null])
    }
  )

  test.each([
    { rung: "its client", client: { currency: "EUR", defaultHourlyRateCents: 4950 } },
    { rung: "the instance", client: { currency: "KWD", defaultHourlyRateCents: null } }
  ])(
    "refuses time on a project in JPY when the rate of $rung is 49.50 in EUR",
    async ({ client: clientValues }) => {
      const { createManualTimeEntry, startTimer, updateTimeEntry } = await import("../mutations")

      await makeSettings({ defaultCurrency: "EUR", defaultHourlyRateCents: 4950 })

      const client = await makeClient(clientValues)
      const project = await makeProject({ clientId: client.id, currency: "JPY" })
      const entry = await makeTimeEntry({ projectId: project.id })

      const results = [
        await createManualTimeEntry(manualInput(project.id)),
        await updateTimeEntry({ ...manualInput(project.id), id: entry.id }),
        await startTimer(timerInput(project.id))
      ]

      expect(results).toEqual([INCONVERTIBLE, INCONVERTIBLE, INCONVERTIBLE])
      expect(await database.select().from(timeEntries)).toEqual([entry])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  // The client has the currency of the instance, not the euro: 50 stored in EUR would be 0.50.
  test("logs time at the rate of a client with no currency when the default one is JPY", async () => {
    const { createManualTimeEntry } = await import("../mutations")

    await makeSettings({ defaultCurrency: "JPY", defaultHourlyRateCents: 20 })

    const client = await makeClient({ currency: null, defaultHourlyRateCents: 50 })
    const project = await makeProject({ clientId: client.id, currency: "JPY" })

    const result = await createManualTimeEntry(manualInput(project.id))
    const [row] = await database.select().from(timeEntries)

    expect("data" in result).toBe(true)
    expect(row?.hourlyRateSnapshotCents).toBe(50)
  })

  test("logs time at zero when the client's rate is zero in another currency", async () => {
    const { createManualTimeEntry } = await import("../mutations")

    await makeSettings({
      defaultCurrency: "EUR",
      defaultHourlyRateCents: toStoredAmount("50.00", "EUR")
    })

    const client = await makeClient({ currency: "EUR", defaultHourlyRateCents: 0 })
    const project = await makeProject({ clientId: client.id, currency: "JPY" })

    await createManualTimeEntry(manualInput(project.id))
    const [row] = await database.select().from(timeEntries)

    expect(row?.hourlyRateSnapshotCents).toBe(0)
  })
})
