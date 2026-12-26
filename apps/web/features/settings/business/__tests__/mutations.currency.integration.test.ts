import { asc, eq, sql } from "drizzle-orm"

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, clients, projects, settings, timeEntries } from "@/database/schema"

import { makeClient, makeProject, makeSettings, makeUser } from "@/tests/factories"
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

const ownerId = "00000000-0000-4000-8000-000000000071"
const ownerSessionId = "session-default-currency-owner"
const ownerEmail = "owner-default-currency@example.com"

const DELETED_AT = new Date("2026-08-05T09:00:00.000Z")

// 50.00 an hour, and a late fee of 40.00 that is at most 25.00, in EUR.
const typedInEuros = {
  defaultCurrency: "EUR",
  defaultTimezone: "UTC",
  defaultHourlyRateCents: 5000,
  lateFeeEnabled: true,
  lateFeeType: "fixed",
  lateFeeAmountCents: 4000,
  lateFeeMaxCents: 2500
} as const

async function saveDefaultCurrency(defaultCurrency: string) {
  const { saveRegionalDefaultsSettings } = await import("../mutations")

  return saveRegionalDefaultsSettings({
    defaultCurrency,
    defaultLocale: "en",
    defaultTimezone: "Europe/Lisbon"
  })
}

async function start(projectId: string) {
  const { startTimer } = await import("@/features/timeTracking/server")

  return startTimer({ projectId, taskId: "", description: "", billable: true, hourlyRate: "" })
}

async function create(clientId: string) {
  const { createProject } = await import("@/features/projects/server")

  return createProject({
    clientId,
    name: "Website",
    budget: "",
    hourlyRate: "",
    startDate: "",
    endDate: "",
    description: "",
    status: "active"
  })
}

async function readSettings() {
  const [row] = await database
    .select({
      currency: settings.defaultCurrency,
      hourlyRate: settings.defaultHourlyRateCents,
      lateFee: settings.lateFeeAmountCents,
      lateFeeMax: settings.lateFeeMaxCents
    })
    .from(settings)

  return row
}

async function readClientRates() {
  return database
    .select({
      name: clients.name,
      currency: clients.currency,
      hourlyRate: clients.defaultHourlyRateCents
    })
    .from(clients)
    .orderBy(asc(clients.name))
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

afterEach(() => {
  mocks.auditInsertFailure.mockReset()
})

describe("changing the default currency", () => {
  test("keeps the numbers of the settings and of the clients that follow it", async () => {
    const settingsRow = await makeSettings(typedInEuros)
    const live = await makeClient({ name: "Live", defaultHourlyRateCents: 6000 })
    const trashed = await makeClient({
      name: "Trashed",
      defaultHourlyRateCents: 4500,
      deletedAt: DELETED_AT
    })
    const own = await makeClient({ name: "Own", currency: "EUR", defaultHourlyRateCents: 4950 })
    const shared = { currency: "EUR", budgetCents: 4950, hourlyRateCents: 4950 }

    await makeClient({ name: "Unrated" })

    const storedProjects = [
      await makeProject({ ...shared, clientId: live.id }),
      await makeProject({ ...shared, clientId: own.id })
    ]

    const result = await saveDefaultCurrency("JPY")
    const projectRows = await database.select().from(projects)

    expect(result).toEqual({
      data: {
        settings: {
          defaultCurrency: "JPY",
          defaultLocale: "en",
          defaultTimezone: "Europe/Lisbon"
        }
      }
    })
    expect(await readSettings()).toEqual({
      currency: "JPY",
      hourlyRate: 50,
      lateFee: 40,
      lateFeeMax: 25
    })
    expect(await readClientRates()).toEqual([
      { name: "Live", currency: null, hourlyRate: 60 },
      { name: "Own", currency: "EUR", hourlyRate: 4950 },
      { name: "Trashed", currency: null, hourlyRate: 45 },
      { name: "Unrated", currency: null, hourlyRate: null }
    ])
    expect(projectRows).toHaveLength(2)
    expect(projectRows).toEqual(expect.arrayContaining(storedProjects))

    const actor = { actorType: "user", actorId: ownerId, sessionId: ownerSessionId }
    const changedRate = { changedFields: ["defaultHourlyRateCents"] }
    const entries = await database.select().from(auditLogs)

    expect(entries).toHaveLength(3)
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ...actor,
          event: "settings.defaultCurrency.changed",
          actorRoles: ["owner"],
          targetEntityType: "settings",
          targetEntityId: settingsRow.id,
          metadata: {
            from: "EUR",
            to: "JPY",
            changedFields: ["defaultHourlyRateCents", "lateFeeAmountCents", "lateFeeMaxCents"],
            clientRateCount: 2
          }
        }),
        expect.objectContaining({
          ...actor,
          event: "client.updated",
          targetEntityId: live.id,
          metadata: changedRate
        }),
        expect.objectContaining({
          ...actor,
          event: "client.updated",
          targetEntityId: trashed.id,
          metadata: changedRate
        })
      ])
    )

    expect(mocks.emit).toHaveBeenCalledTimes(2)
    expect(mocks.emit).toHaveBeenCalledWith("client.updated", {
      clientId: live.id,
      userId: ownerId,
      ...changedRate
    })
    expect(mocks.emit).toHaveBeenCalledWith("client.updated", {
      clientId: trashed.id,
      userId: ownerId,
      ...changedRate
    })
  })

  test("keeps the numbers in a currency with more decimals", async () => {
    await makeSettings(typedInEuros)
    await makeClient({ name: "Live", defaultHourlyRateCents: 6000 })
    await makeClient({ name: "Trashed", defaultHourlyRateCents: 4500, deletedAt: DELETED_AT })

    const result = await saveDefaultCurrency("KWD")

    expect("data" in result).toBe(true)
    expect(await readSettings()).toEqual({
      currency: "KWD",
      hourlyRate: 50_000,
      lateFee: 40_000,
      lateFeeMax: 25_000
    })
    expect(await readClientRates()).toEqual([
      { name: "Live", currency: null, hourlyRate: 60_000 },
      { name: "Trashed", currency: null, hourlyRate: 45_000 }
    ])
  })

  test("keeps every stored amount between currencies with the same decimals", async () => {
    await makeSettings(typedInEuros)
    await makeClient({ name: "Following", defaultHourlyRateCents: 4950 })

    await saveDefaultCurrency("USD")

    expect(await readSettings()).toEqual({
      currency: "USD",
      hourlyRate: 5000,
      lateFee: 4000,
      lateFeeMax: 2500
    })
    expect(await readClientRates()).toEqual([
      { name: "Following", currency: null, hourlyRate: 4950 }
    ])
    expect(await database.select().from(auditLogs)).toEqual([
      expect.objectContaining({
        event: "settings.defaultCurrency.changed",
        metadata: { from: "EUR", to: "USD", changedFields: [], clientRateCount: 1 }
      })
    ])
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  test("writes no audit entry when another setting is saved", async () => {
    await makeSettings(typedInEuros)

    const result = await saveDefaultCurrency("EUR")

    expect("data" in result).toBe(true)
    expect(await database.select().from(settings)).toMatchObject([
      { ...typedInEuros, defaultTimezone: "Europe/Lisbon" }
    ])
    expect(await database.select().from(auditLogs)).toEqual([])
  })

  test.each([
    {
      name: "the default hourly rate",
      amounts: { defaultHourlyRateCents: 4950 },
      client: {},
      message:
        "The default hourly rate is a number that JPY cannot hold. Change it in the invoicing settings first"
    },
    {
      name: "the late fee",
      amounts: { lateFeeAmountCents: 4950 },
      client: {},
      message:
        "The late fee is a number that JPY cannot hold. Change it in the invoicing settings first"
    },
    {
      name: "the maximum late fee",
      amounts: { lateFeeMaxCents: 4950 },
      client: {},
      message:
        "The maximum late fee is a number that JPY cannot hold. Change it in the invoicing settings first"
    },
    {
      name: "the rate of a client",
      amounts: {},
      client: { defaultHourlyRateCents: 4950 },
      message: "The hourly rate of client Acme is a number that JPY cannot hold. Change it first"
    },
    {
      name: "the rate of a client in the trash",
      amounts: {},
      client: { defaultHourlyRateCents: 4950, deletedAt: DELETED_AT },
      message:
        "The hourly rate of client Acme is a number that JPY cannot hold. Restore the client from the trash and change it first"
    }
  ])("is refused and changes nothing when $name is 49.50", async ({ amounts, client, message }) => {
    const settingsRow = await makeSettings({ ...typedInEuros, ...amounts })
    const storedClients = [
      await makeClient({ defaultHourlyRateCents: 5000 }),
      await makeClient({ name: "Acme", ...client })
    ]

    const result = await saveDefaultCurrency("JPY")
    const clientRows = await database.select().from(clients)

    expect(result).toEqual({ error: message })
    expect(await database.select().from(settings)).toEqual([settingsRow])
    expect(clientRows).toHaveLength(2)
    expect(clientRows).toEqual(expect.arrayContaining(storedClients))
    expect(await database.select().from(auditLogs)).toEqual([])
    expect(mocks.emit).not.toHaveBeenCalled()
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // The entries of the settings and of the first client are stored by then.
  test("changes nothing when the audit entry of a client cannot be written", async () => {
    const settingsRow = await makeSettings(typedInEuros)
    const storedClients = [
      await makeClient({ defaultHourlyRateCents: 5000 }),
      await makeClient({ defaultHourlyRateCents: 6000 })
    ]

    mocks.auditInsertFailure
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error("audit insert refused")
      })

    const result = await saveDefaultCurrency("JPY")
    const clientRows = await database.select().from(clients)

    expect(result).toEqual({ error: "Failed to update business settings" })
    expect(await database.select().from(settings)).toEqual([settingsRow])
    expect(clientRows).toHaveLength(2)
    expect(clientRows).toEqual(expect.arrayContaining(storedClients))
    expect(await database.select().from(auditLogs)).toEqual([])
    expect(mocks.emit).not.toHaveBeenCalled()
  })
})

describe("changing the default currency while it is read", () => {
  // The row lock keeps both saves from writing the settings. If both could read them first, the
  // second would rescale a rate that the first has rescaled.
  test("keeps the settings and a client in one currency when it is saved twice at once", async () => {
    await makeSettings(typedInEuros)
    await makeClient({ name: "Following", defaultHourlyRateCents: 6000 })

    const gate = await holdTransaction((transaction) =>
      transaction.select({ id: settings.id }).from(settings).for("share")
    )
    const saves = [saveDefaultCurrency("JPY"), saveDefaultCurrency("KWD")]

    try {
      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    for (const result of await Promise.all(saves)) expect("data" in result).toBe(true)

    const stored = await readSettings()
    const [client] = await readClientRates()

    expect([
      { currency: "JPY", hourlyRate: 50, clientRate: 60 },
      { currency: "KWD", hourlyRate: 50_000, clientRate: 60_000 }
    ]).toContainEqual({
      currency: stored?.currency,
      hourlyRate: stored?.hourlyRate,
      clientRate: client?.hourlyRate
    })
  })

  // Another save has changed the currency, and waits to commit.
  test("accepts a withdrawn currency only while the settings hold it", async () => {
    await makeSettings({ ...typedInEuros, defaultCurrency: "BGN" })

    const change = await holdTransaction((transaction) =>
      transaction.update(settings).set({ defaultCurrency: "EUR" })
    )
    const saving = saveDefaultCurrency("BGN")

    try {
      await waitForBlockedConnections(1)
    } finally {
      await change.commit()
    }

    expect(await saving).toEqual({ error: "BGN is not available, select another currency" })
    expect(await readSettings()).toMatchObject({ currency: "EUR" })
  })

  // The row lock stops the timer between the settings and the client.
  test("starts a timer at the rate its client had when the timer came first", async () => {
    await makeSettings(typedInEuros)

    const client = await makeClient({ name: "Following", defaultHourlyRateCents: 6000 })
    const project = await makeProject({ clientId: client.id, currency: "EUR" })
    const gate = await holdTransaction((transaction) =>
      transaction.select().from(clients).where(eq(clients.id, client.id)).for("update")
    )
    const starting = start(project.id)
    let changing: ReturnType<typeof saveDefaultCurrency> | undefined

    try {
      await waitForBlockedConnections(1)

      changing = saveDefaultCurrency("JPY")

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await starting)).toBe(true)
    expect("data" in ((await changing) ?? {})).toBe(true)

    const [entry] = await database.select().from(timeEntries)

    expect(entry?.hourlyRateSnapshotCents).toBe(6000)
    expect(await readClientRates()).toEqual([{ name: "Following", currency: null, hourlyRate: 60 }])
  })

  // The table lock stops the change at its first audit entry, with the settings held.
  test("creates a project that came second in the new currency", async () => {
    await makeSettings(typedInEuros)

    const client = await makeClient()
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${auditLogs} in share mode`)
    )
    const changing = saveDefaultCurrency("JPY")
    let creating: ReturnType<typeof create> | undefined

    try {
      await waitForBlockedConnections(1)

      creating = create(client.id)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await changing)).toBe(true)
    expect(await creating).toEqual({
      data: { project: expect.objectContaining({ currency: "JPY" }) }
    })
  })
})
