import { eq } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, clients, organizations, settings } from "@/database/schema"

import { makeClient, makeOrganization, makeSettings, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

const mocks = vi.hoisted(() => ({
  createOrganization: vi.fn(),
  emit: vi.fn(),
  getActiveMemberRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn(),
  revalidatePath: vi.fn(),
  setActiveOrganization: vi.fn()
}))

vi.mock("@remit/core", async (importOriginal) => {
  const { withIsoRescale } = await import("@/tests/support/isoRescale")

  return withIsoRescale(await importOriginal<typeof import("@remit/core")>())
})

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      createOrganization: mocks.createOrganization,
      getActiveMemberRole: mocks.getActiveMemberRole,
      getSession: mocks.getSession,
      setActiveOrganization: mocks.setActiveOrganization
    }
  }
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

const ownerId = "00000000-0000-4000-8000-000000000031"
const ownerSessionId = "session-setup-owner"
const ownerEmail = "owner-setup@example.com"

const validBusinessProfile = {
  businessName: "Acme Studio",
  businessEmail: "billing@example.com",
  businessTaxId: "VAT123",
  businessCountry: "US",
  defaultCurrency: "USD"
}

describe("setup mutations", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.createOrganization.mockResolvedValue({
      id: "00000000-0000-4000-8000-000000000032"
    })
    mocks.setActiveOrganization.mockResolvedValue(undefined)
    mocks.getActiveMemberRole.mockResolvedValue({ role: "owner" })
  })

  test("creates settings and creates the owner organization when setup starts from an empty database", async () => {
    const { saveBusinessProfile } = await import("../mutations")

    const result = await saveBusinessProfile(validBusinessProfile)
    const settingsRow = await database.query.settings.findFirst()
    const organizationRows = await database.select().from(organizations)

    expect(result).toEqual({ data: { success: true } })
    expect(settingsRow).toEqual(
      expect.objectContaining({
        businessName: "Acme Studio",
        businessEmail: "billing@example.com",
        businessTaxId: "VAT123",
        businessCountry: "US",
        defaultCurrency: "USD"
      })
    )
    expect(organizationRows).toHaveLength(0)
    expect(mocks.createOrganization).toHaveBeenCalledWith({
      headers: expect.any(Headers),
      body: {
        name: "Acme Studio",
        slug: "acme-studio"
      }
    })
    expect(mocks.setActiveOrganization).toHaveBeenCalledWith({
      headers: expect.any(Headers),
      body: {
        organizationId: "00000000-0000-4000-8000-000000000032"
      }
    })
  })

  test("updates existing settings and activates the existing organization when setup is resumed", async () => {
    const { saveBusinessProfile } = await import("../mutations")

    await makeSettings({ businessName: "Old Studio" })
    const organization = await makeOrganization({ name: "Old Studio", slug: "old-studio" })

    const result = await saveBusinessProfile({
      ...validBusinessProfile,
      businessEmail: "",
      businessTaxId: ""
    })
    const settingsRow = await database.query.settings.findFirst()

    expect(result).toEqual({ data: { success: true } })
    expect(settingsRow).toEqual(
      expect.objectContaining({
        businessName: "Acme Studio",
        businessEmail: null,
        businessTaxId: null,
        businessCountry: "US",
        defaultCurrency: "USD"
      })
    )
    expect(mocks.createOrganization).not.toHaveBeenCalled()
    expect(mocks.setActiveOrganization).toHaveBeenCalledWith({
      headers: expect.any(Headers),
      body: {
        organizationId: organization.id
      }
    })
    expect(mocks.getActiveMemberRole).toHaveBeenCalledWith({
      headers: expect.any(Headers),
      query: {
        organizationId: organization.id
      }
    })
  })

  test.each([
    ["BGN", "BGN is not available, select another currency"],
    ["XAU", "Select a currency."],
    ["ZZZ", "Select a currency."]
  ])("refuses to set up an instance in %s", async (defaultCurrency, message) => {
    const { saveBusinessProfile } = await import("../mutations")

    const result = await saveBusinessProfile({ ...validBusinessProfile, defaultCurrency })

    expect(result).toEqual({ error: message })
    expect(await database.select().from(settings)).toEqual([])
    expect(mocks.createOrganization).not.toHaveBeenCalled()
  })

  test("accepts a withdrawn currency when setup resumes on settings that hold it", async () => {
    const { saveBusinessProfile } = await import("../mutations")

    await makeSettings({ defaultCurrency: "BGN" })
    await makeOrganization({ name: "Old Studio", slug: "old-studio" })

    const refused = await saveBusinessProfile({ ...validBusinessProfile, defaultCurrency: "EEK" })
    const accepted = await saveBusinessProfile({ ...validBusinessProfile, defaultCurrency: "BGN" })
    const settingsRow = await database.query.settings.findFirst()

    expect(refused).toEqual({ error: "EEK is not available, select another currency" })
    expect(accepted).toEqual({ data: { success: true } })
    expect(settingsRow).toMatchObject({ businessName: "Acme Studio", defaultCurrency: "BGN" })
  })

  // 50.00 and 60.00 an hour.
  test("keeps the numbers typed in the default currency when setup resumes with another one", async () => {
    const { saveBusinessProfile } = await import("../mutations")

    const settingsRow = await makeSettings({ defaultCurrency: "EUR", defaultHourlyRateCents: 5000 })
    const client = await makeClient({ currency: null, defaultHourlyRateCents: 6000 })

    await makeOrganization({ name: "Old Studio", slug: "old-studio" })

    const result = await saveBusinessProfile({ ...validBusinessProfile, defaultCurrency: "JPY" })

    expect(result).toEqual({ data: { success: true } })
    expect(await database.select().from(settings)).toMatchObject([
      { businessName: "Acme Studio", defaultCurrency: "JPY", defaultHourlyRateCents: 50 }
    ])
    expect(await database.select().from(clients)).toMatchObject([
      { id: client.id, currency: null, defaultHourlyRateCents: 60 }
    ])

    const entries = await database.select().from(auditLogs)

    expect(entries).toHaveLength(2)
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "settings.defaultCurrency.changed",
          actorId: ownerId,
          sessionId: ownerSessionId,
          actorRoles: ["owner"],
          targetEntityId: settingsRow.id,
          metadata: {
            from: "EUR",
            to: "JPY",
            changedFields: ["defaultHourlyRateCents"],
            clientRateCount: 1
          }
        }),
        expect.objectContaining({ event: "client.updated", targetEntityId: client.id })
      ])
    )
  })

  test("changes no settings for a user who is not the owner of the organization", async () => {
    const { saveBusinessProfile } = await import("../mutations")

    const settingsRow = await makeSettings({ businessName: "Old Studio" })

    await makeOrganization({ name: "Old Studio", slug: "old-studio" })

    mocks.getActiveMemberRole.mockResolvedValueOnce({ role: "assistant" })

    const result = await saveBusinessProfile(validBusinessProfile)

    expect(result).toEqual({ error: "Something went wrong" })
    expect(await database.select().from(settings)).toEqual([settingsRow])
  })

  test("returns unauthorized without writing setup settings when there is no session", async () => {
    const { saveBusinessProfile } = await import("../mutations")

    mocks.getSession.mockResolvedValueOnce(null)

    const result = await saveBusinessProfile(validBusinessProfile)
    const settingsRows = await database
      .select()
      .from(settings)
      .where(eq(settings.businessName, "Acme Studio"))

    expect(result).toEqual({ error: "You must be signed in to do that" })
    expect(settingsRows).toHaveLength(0)
    expect(mocks.createOrganization).not.toHaveBeenCalled()
    expect(mocks.setActiveOrganization).not.toHaveBeenCalled()
  })
})
