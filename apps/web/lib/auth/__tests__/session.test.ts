import { beforeEach, describe, expect, test, vi } from "vitest"

const USER_ID = "00000000-0000-0000-0000-000000000001"
const ORGANIZATION_ID = "00000000-0000-0000-0000-000000000002"
const SESSION_TOKEN = "session-token"
const MEMBERS_USER_ID = "members.userId"
const MEMBERS_ORGANIZATION_ID = "members.organizationId"
const ORGANIZATIONS_ID = "organizations.id"

const requestHeaders = new Headers()

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  setActiveOrganization: vi.fn(),
  headers: vi.fn(),
  notFound: vi.fn(),
  redirect: vi.fn(),
  findOrganization: vi.fn(),
  findMember: vi.fn(),
  eq: vi.fn(),
  and: vi.fn()
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
  redirect: mocks.redirect
}))

vi.mock("drizzle-orm", () => ({
  eq: mocks.eq,
  and: mocks.and
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: mocks.getSession,
      setActiveOrganization: mocks.setActiveOrganization
    }
  }
}))

vi.mock("@/database", () => ({
  database: {
    query: {
      organizations: {
        findFirst: mocks.findOrganization
      },
      members: {
        findFirst: mocks.findMember
      }
    }
  }
}))

vi.mock("@/database/schema", () => ({
  members: {
    userId: MEMBERS_USER_ID,
    organizationId: MEMBERS_ORGANIZATION_ID
  },
  organizations: {
    id: ORGANIZATIONS_ID
  }
}))

describe("requireRole", () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mocks.headers.mockResolvedValue(requestHeaders)
    mocks.getSession.mockResolvedValue({
      session: {
        token: SESSION_TOKEN,
        activeOrganizationId: null
      },
      user: {
        id: USER_ID
      }
    })
    mocks.notFound.mockImplementation(() => {
      throw new Error("NEXT_NOT_FOUND")
    })
    mocks.redirect.mockImplementation((path: string) => {
      throw new Error(`NEXT_REDIRECT:${path}`)
    })
    mocks.findOrganization.mockResolvedValue({ id: ORGANIZATION_ID })
    mocks.findMember.mockResolvedValue({ role: "owner" })
    mocks.setActiveOrganization.mockResolvedValue(undefined)
    mocks.eq.mockImplementation((field: string, value: string) => ({ eq: [field, value] }))
    mocks.and.mockImplementation((...clauses: unknown[]) => ({ and: clauses }))
  })

  test("resolves the caller's role from the business organization", async () => {
    const { requireRole } = await import("../session")

    await expect(requireRole("owner")).resolves.toMatchObject({ role: "owner" })

    expect(mocks.findMember).toHaveBeenCalledWith({
      columns: { role: true },
      where: expect.anything()
    })
    expect(mocks.eq).toHaveBeenCalledWith(MEMBERS_USER_ID, USER_ID)
    expect(mocks.eq).toHaveBeenCalledWith(MEMBERS_ORGANIZATION_ID, ORGANIZATION_ID)
  })

  test("accepts any matching role from a required role list", async () => {
    mocks.findMember.mockResolvedValueOnce({ role: "accountant" })

    const { requireRole } = await import("../session")

    await expect(requireRole(["owner", "accountant"])).resolves.toMatchObject({
      role: "accountant"
    })

    expect(mocks.notFound).not.toHaveBeenCalled()
  })

  test("activates the business organization when the session has another active", async () => {
    mocks.getSession.mockResolvedValue({
      session: {
        token: SESSION_TOKEN,
        activeOrganizationId: "11111111-1111-1111-1111-111111111111"
      },
      user: { id: USER_ID }
    })

    const { requireRole } = await import("../session")

    await requireRole("owner")

    expect(mocks.setActiveOrganization).toHaveBeenCalledWith({
      headers: requestHeaders,
      body: { organizationId: ORGANIZATION_ID }
    })
  })

  test("does not rewrite the active organization when it is already the business one", async () => {
    mocks.getSession.mockResolvedValue({
      session: { token: SESSION_TOKEN, activeOrganizationId: ORGANIZATION_ID },
      user: { id: USER_ID }
    })

    const { requireRole } = await import("../session")

    await requireRole("owner")

    expect(mocks.setActiveOrganization).not.toHaveBeenCalled()
  })

  test("redirects anonymous users to login", async () => {
    mocks.getSession.mockResolvedValueOnce(null)

    const { requireRole } = await import("../session")

    await expect(requireRole("owner")).rejects.toThrow("NEXT_REDIRECT:/login")

    expect(mocks.redirect).toHaveBeenCalledWith("/login")
    expect(mocks.findOrganization).not.toHaveBeenCalled()
    expect(mocks.findMember).not.toHaveBeenCalled()
  })

  test("returns not found when the business-organization role is not allowed", async () => {
    mocks.findMember.mockResolvedValueOnce({ role: "assistant" })

    const { requireRole } = await import("../session")

    await expect(requireRole("owner")).rejects.toThrow("NEXT_NOT_FOUND")

    expect(mocks.notFound).toHaveBeenCalled()
  })

  test("returns not found when the member row carries an unknown role", async () => {
    mocks.findMember.mockResolvedValueOnce({ role: "viewer" })

    const { requireRole } = await import("../session")

    await expect(requireRole("owner")).rejects.toThrow("NEXT_NOT_FOUND")

    expect(mocks.notFound).toHaveBeenCalled()
  })

  // The hole this change closes: a caller who is not a member of the business organization resolves
  // to no role, even when the session carries an active organization of their own, and is refused.
  test("returns not found for a non-member even with an active organization set", async () => {
    mocks.getSession.mockResolvedValue({
      session: {
        token: SESSION_TOKEN,
        activeOrganizationId: "22222222-2222-2222-2222-222222222222"
      },
      user: { id: USER_ID }
    })
    mocks.findMember.mockResolvedValueOnce(null)

    const { requireRole } = await import("../session")

    await expect(requireRole("owner")).rejects.toThrow("NEXT_NOT_FOUND")

    expect(mocks.setActiveOrganization).not.toHaveBeenCalled()
    expect(mocks.notFound).toHaveBeenCalled()
  })

  test("returns not found when the instance has no organization", async () => {
    mocks.findOrganization.mockResolvedValueOnce(undefined)

    const { requireRole } = await import("../session")

    await expect(requireRole("owner")).rejects.toThrow("NEXT_NOT_FOUND")

    expect(mocks.findMember).not.toHaveBeenCalled()
    expect(mocks.notFound).toHaveBeenCalled()
  })
})
