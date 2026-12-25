import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  revalidatePath: vi.fn(),
  getSession: vi.fn(),
  createOrganization: vi.fn(),
  setActiveOrganization: vi.fn(),
  getActiveMemberRole: vi.fn(),
  organizationsFindFirst: vi.fn(),
  saveSettingsWithCurrency: vi.fn(),
  loggerError: vi.fn()
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath
}))

vi.mock("@/lib/i18n/server", () => ({
  t: (key: string) => key
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: mocks.getSession,
      createOrganization: mocks.createOrganization,
      setActiveOrganization: mocks.setActiveOrganization,
      getActiveMemberRole: mocks.getActiveMemberRole
    }
  }
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError
  }
}))

vi.mock("@/database", () => ({
  database: {
    query: {
      organizations: {
        findFirst: mocks.organizationsFindFirst
      }
    }
  }
}))

vi.mock("../defaultCurrency", () => ({
  saveSettingsWithCurrency: mocks.saveSettingsWithCurrency
}))

const validBusinessProfile = {
  businessName: "Acme Studio",
  businessEmail: "billing@example.com",
  businessTaxId: "VAT123",
  businessCountry: "US",
  defaultCurrency: "USD"
}

describe("setup business profile mutation", () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mocks.headers.mockResolvedValue(new Headers())
    mocks.getSession.mockResolvedValue({ session: { id: "session-1" }, user: { id: "user-1" } })
    mocks.saveSettingsWithCurrency.mockResolvedValue({ data: { success: true } })
    mocks.organizationsFindFirst.mockResolvedValue(null)
    mocks.createOrganization.mockImplementation(() => Promise.resolve({ id: "org-1" }))
    mocks.setActiveOrganization.mockResolvedValue(undefined)
    mocks.getActiveMemberRole.mockResolvedValue({ role: "owner" })
  })

  test("creates settings and owner organization when setup has no existing rows", async () => {
    const { saveBusinessProfile } = await import("../mutations")

    const result = await saveBusinessProfile(validBusinessProfile)

    expect(result).toEqual({ data: { success: true } })
    expect(mocks.saveSettingsWithCurrency).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", sessionId: "session-1", role: "owner" }),
      {
        businessName: "Acme Studio",
        businessEmail: "billing@example.com",
        businessTaxId: "VAT123",
        businessCountry: "US",
        defaultCurrency: "USD"
      }
    )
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
        organizationId: "org-1"
      }
    })
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/setup")
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/")
  })

  test("updates settings and requires owner role when an organization already exists", async () => {
    mocks.organizationsFindFirst.mockResolvedValueOnce({ id: "org-1" })

    const { saveBusinessProfile } = await import("../mutations")

    const result = await saveBusinessProfile({
      ...validBusinessProfile,
      businessEmail: "",
      businessTaxId: ""
    })

    expect(result).toEqual({ data: { success: true } })
    expect(mocks.saveSettingsWithCurrency).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", sessionId: "session-1", role: "owner" }),
      {
        businessName: "Acme Studio",
        businessEmail: null,
        businessTaxId: null,
        businessCountry: "US",
        defaultCurrency: "USD"
      }
    )
    expect(mocks.createOrganization).not.toHaveBeenCalled()
    expect(mocks.getActiveMemberRole).toHaveBeenCalledWith({
      headers: expect.any(Headers),
      query: {
        organizationId: "org-1"
      }
    })
  })

  test("returns unauthorized without writing settings when there is no session", async () => {
    mocks.getSession.mockResolvedValueOnce(null)

    const { saveBusinessProfile } = await import("../mutations")

    const result = await saveBusinessProfile(validBusinessProfile)

    expect(result).toEqual({ error: "errors.unauthorized" })
    expect(mocks.saveSettingsWithCurrency).not.toHaveBeenCalled()
    expect(mocks.createOrganization).not.toHaveBeenCalled()
  })

  test("returns a validation error without writing settings when the profile is invalid", async () => {
    const { saveBusinessProfile } = await import("../mutations")

    const result = await saveBusinessProfile({
      ...validBusinessProfile,
      businessName: ""
    })

    expect(result).toEqual({ error: "Business name is required." })
    expect(mocks.saveSettingsWithCurrency).not.toHaveBeenCalled()
    expect(mocks.createOrganization).not.toHaveBeenCalled()
  })
})
