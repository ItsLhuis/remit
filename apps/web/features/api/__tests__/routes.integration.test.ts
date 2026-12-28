import { NextRequest } from "next/server"

import { eq } from "drizzle-orm"

import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest"

import { issueApiToken } from "@/lib/apiToken"

import { apiTokens, auditLogs, members } from "@/database/schema"

import {
  makeApiToken,
  makeClient,
  makeExpense,
  makeInvoice,
  makeLineItem,
  makeMember,
  makeOrganization,
  makeProject,
  makeSettings,
  makeTimeEntry,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  consume: vi.fn()
}))

// Only the limiter is stubbed; the trip counter behind the audit entry runs against the test Redis.
vi.mock("@/lib/rateLimit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rateLimit")>()),
  rateLimitInstance: { consume: mocks.consume }
}))

type ApiTokenScopeValue =
  "clients:read" | "projects:read" | "invoices:read" | "time_entries:read" | "expenses:read"

async function makeCaller(
  role: "owner" | "accountant" | "assistant",
  scopes: ApiTokenScopeValue[]
) {
  const user = await makeUser()
  const organization = await makeOrganization()

  await makeMember({ userId: user.id, organizationId: organization.id, role })

  return { user, token: await makeApiToken({ createdByUserId: user.id, scopes }) }
}

function apiRequest(path: string, token?: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {}
  })
}

async function getClients(path: string, token?: string) {
  const { GET } = await import("@/app/api/v1/clients/route")

  return GET(apiRequest(path, token))
}

// The route modules pull in every feature's server graph, and the first import compiles all of it.
// Paying that once here keeps the first test's budget for the behaviour it asserts.
beforeAll(async () => {
  await Promise.all([
    import("@/app/api/v1/clients/route"),
    import("@/app/api/v1/clients/[id]/route"),
    import("@/app/api/v1/invoices/route"),
    import("@/app/api/v1/expenses/route"),
    import("@/app/api/v1/invoices/[id]/route"),
    import("@/app/api/v1/openapi.json/route"),
    import("@/app/api/v1/projects/route"),
    import("@/app/api/v1/time-entries/route")
  ])
}, 180_000)

beforeEach(() => {
  mocks.consume.mockReset()
  mocks.consume.mockResolvedValue({ allowed: true, remaining: 10, resetAt: new Date() })
})

describe("public API reads", () => {
  test("lists clients as a page without their notes, portal token or image key", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    await makeClient({
      name: "Acme",
      notes: "Covered by the Acme NDA",
      portalToken: "portal-bearer-secret"
    })

    const response = await getClients("/api/v1/clients", token.token)
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(JSON.parse(text)).toMatchObject({
      data: [expect.objectContaining({ name: "Acme" })],
      pagination: { page: 1, perPage: 25, total: 1 }
    })
    expect(text).not.toContain("Covered by the Acme NDA")
    expect(text).not.toContain("portal-bearer-secret")
  })

  test("returns one client's detail and still omits its notes", async () => {
    const { token } = await makeCaller("accountant", ["clients:read"])
    const client = await makeClient({ notes: "Private note" })
    const { GET } = await import("@/app/api/v1/clients/[id]/route")

    const response = await GET(apiRequest(`/api/v1/clients/${client.id}`, token.token), {
      params: Promise.resolve({ id: client.id })
    })
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(JSON.parse(text).data.id).toBe(client.id)
    expect(text).not.toContain("Private note")
  })

  test("returns a client's balance in its own currency, the default one when it has none", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    await makeSettings({ defaultCurrency: "JPY" })

    const client = await makeClient({ currency: null })

    await makeInvoice({
      clientId: client.id,
      status: "sent",
      currency: "EUR",
      totalCents: toStoredAmount("500.00", "EUR")
    })
    await makeInvoice({
      clientId: client.id,
      status: "sent",
      currency: "JPY",
      totalCents: toStoredAmount("300", "JPY")
    })

    const { GET } = await import("@/app/api/v1/clients/[id]/route")

    const list = await getClients("/api/v1/clients", token.token)
    const detail = await GET(apiRequest(`/api/v1/clients/${client.id}`, token.token), {
      params: Promise.resolve({ id: client.id })
    })
    const balance = {
      currency: "JPY",
      outstandingBalanceCents: toStoredAmount("300", "JPY")
    }

    expect(await list.json()).toMatchObject({ data: [balance], pagination: { total: 1 } })
    expect(await detail.json()).toMatchObject({ data: balance })
  })

  // Each invoice can be saved. A JSON number cannot hold what they add up to.
  test("answers with an error when a client owes more than a number can hold", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])
    const client = await makeClient({ currency: "EUR" })
    const largest = { clientId: client.id, currency: "EUR", totalCents: 9_007_199_254_740_991 }

    await makeInvoice({ ...largest, status: "sent" })
    await makeInvoice({ ...largest, status: "sent" })

    const response = await getClients("/api/v1/clients", token.token)

    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: { code: "internal_error" } })
  })

  test("lists a project with the largest budget and rate that can be saved", async () => {
    const { token } = await makeCaller("owner", ["projects:read"])
    const { GET } = await import("@/app/api/v1/projects/route")

    await makeProject({
      budgetCents: Number.MAX_SAFE_INTEGER,
      hourlyRateCents: Number.MAX_SAFE_INTEGER
    })

    const response = await GET(apiRequest("/api/v1/projects", token.token))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      data: [
        expect.objectContaining({
          budgetCents: 9_007_199_254_740_991,
          hourlyRateCents: 9_007_199_254_740_991
        })
      ]
    })
  })

  test("returns an invoice with its line items and without its public bearer token", async () => {
    const { token } = await makeCaller("owner", ["invoices:read"])
    const invoice = await makeInvoice()
    const { GET } = await import("@/app/api/v1/invoices/[id]/route")

    const response = await GET(apiRequest(`/api/v1/invoices/${invoice.id}`, token.token), {
      params: Promise.resolve({ id: invoice.id })
    })
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(JSON.parse(text).data.lineItems).toEqual([])
    expect(text).not.toContain(String(invoice.publicToken))
  })

  test("returns every decimal of a quantity, of a unit price and of a percentage", async () => {
    const { token } = await makeCaller("owner", ["invoices:read", "expenses:read"])
    const { GET: getInvoice } = await import("@/app/api/v1/invoices/[id]/route")
    const { GET: getExpenses } = await import("@/app/api/v1/expenses/route")

    const invoice = await makeInvoice()

    await makeLineItem({
      invoiceId: invoice.id,
      quantity: "99999999999999.999999",
      unitPrice: "0.0042",
      discountType: "percentage",
      discountPercentage: "0.000001",
      taxPercentageSnapshot: "9.975"
    })
    await makeExpense({ rebillable: true, markupPercentage: "999.999999" })

    const document = await getInvoice(apiRequest(`/api/v1/invoices/${invoice.id}`, token.token), {
      params: Promise.resolve({ id: invoice.id })
    })
    const spending = await getExpenses(apiRequest("/api/v1/expenses", token.token))

    expect(await document.json()).toMatchObject({
      data: {
        lineItems: [
          {
            quantity: "99999999999999.999999",
            unitPrice: "0.0042",
            discountPercentage: 0.000001,
            taxPercentage: 9.975
          }
        ]
      }
    })
    expect(await spending.json()).toMatchObject({ data: [{ markupPercentage: 999.999999 }] })
  })

  test("values time and expenses to the cent their lists show", async () => {
    const { token } = await makeCaller("owner", ["time_entries:read", "expenses:read"])
    const { GET: getTimeEntries } = await import("@/app/api/v1/time-entries/route")
    const { GET: getExpenses } = await import("@/app/api/v1/expenses/route")

    await makeTimeEntry({ durationSeconds: 2934, hourlyRateSnapshotCents: 9500 })
    await makeExpense({ amountCents: 90, rebillable: true, markupPercentage: "15.00" })

    const time = await getTimeEntries(apiRequest("/api/v1/time-entries", token.token))
    const spending = await getExpenses(apiRequest("/api/v1/expenses", token.token))

    expect(await time.json()).toMatchObject({ data: [{ amountCents: 7743 }] })
    expect(await spending.json()).toMatchObject({
      data: [{ markupPercentage: 15, rebillableCents: 104 }]
    })
  })

  test("returns time and expenses worth the largest amount there is", async () => {
    const { token } = await makeCaller("owner", ["time_entries:read", "expenses:read"])
    const { GET: getTimeEntries } = await import("@/app/api/v1/time-entries/route")
    const { GET: getExpenses } = await import("@/app/api/v1/expenses/route")

    await makeTimeEntry({ hourlyRateSnapshotCents: 9_007_199_254_740_991 })
    await makeExpense({
      amountCents: 8_188_362_958_855_446,
      rebillable: true,
      markupPercentage: "10.00"
    })

    const time = await getTimeEntries(apiRequest("/api/v1/time-entries", token.token))
    const spending = await getExpenses(apiRequest("/api/v1/expenses", token.token))

    expect(await time.json()).toMatchObject({ data: [{ amountCents: 9_007_199_254_740_991 }] })
    expect(await spending.json()).toMatchObject({
      data: [{ rebillableCents: 9_007_199_254_740_991 }]
    })
  })

  test("answers a malformed id and an unknown id with the same not-found", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])
    const { GET } = await import("@/app/api/v1/clients/[id]/route")

    const malformed = await GET(apiRequest("/api/v1/clients/nope", token.token), {
      params: Promise.resolve({ id: "nope" })
    })
    const unknown = await GET(apiRequest("/api/v1/clients/x", token.token), {
      params: Promise.resolve({ id: "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8b9c" })
    })

    expect(malformed.status).toBe(404)
    expect(await malformed.json()).toEqual(await unknown.json())
  })

  test("refuses an unsupported query parameter and a page size over the limit", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    const filtered = await getClients("/api/v1/clients?status=deleted", token.token)
    const oversized = await getClients("/api/v1/clients?perPage=1000", token.token)

    expect(filtered.status).toBe(400)
    expect(oversized.status).toBe(400)
  })

  test("serves the OpenAPI document to any live token whatever its scopes", async () => {
    const { token } = await makeCaller("assistant", ["expenses:read"])
    const { GET } = await import("@/app/api/v1/openapi.json/route")

    const response = await GET(apiRequest("/api/v1/openapi.json", token.token))

    expect(response.status).toBe(200)
    expect((await response.json()).openapi).toBe("3.1.0")
  })
})

describe("public API token enforcement", () => {
  test("answers a token lacking the scope exactly as it answers an unknown or absent one", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])
    const { GET } = await import("@/app/api/v1/invoices/route")

    const outOfScope = await GET(apiRequest("/api/v1/invoices", token.token))
    const unknown = await GET(apiRequest("/api/v1/invoices", issueApiToken().token))
    const absent = await GET(apiRequest("/api/v1/invoices"))

    expect(outOfScope.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(absent.status).toBe(401)
    expect(await outOfScope.json()).toEqual(await unknown.json())
  })

  test("refuses a revoked token on the very next request", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    const before = await getClients("/api/v1/clients", token.token)

    await database
      .update(apiTokens)
      .set({ revokedAt: new Date() })
      .where(eq(apiTokens.id, token.id))

    const after = await getClients("/api/v1/clients", token.token)

    expect(before.status).toBe(200)
    expect(after.status).toBe(401)
  })

  test("refuses a token whose expiry has passed", async () => {
    const user = await makeUser()
    const organization = await makeOrganization()

    await makeMember({ userId: user.id, organizationId: organization.id, role: "owner" })

    const token = await makeApiToken({
      createdByUserId: user.id,
      expiresAt: new Date(Date.now() - 1000)
    })

    const response = await getClients("/api/v1/clients", token.token)

    expect(response.status).toBe(401)
  })

  test("stops every token of a creator whose membership is removed", async () => {
    const { user, token } = await makeCaller("accountant", ["clients:read"])

    await database.delete(members).where(eq(members.userId, user.id))

    const response = await getClients("/api/v1/clients", token.token)

    expect(response.status).toBe(401)
  })

  // The business organization exists, but its creator never joined it, so the role resolves to null
  // and the token is refused exactly as an unknown one is.
  test("refuses a token whose creator is not a member of the business organization", async () => {
    const user = await makeUser()

    await makeOrganization()

    const token = await makeApiToken({ createdByUserId: user.id, scopes: ["clients:read"] })

    const response = await getClients("/api/v1/clients", token.token)

    expect(response.status).toBe(401)
  })

  test("keys the rate limit on the token once the token is known", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    await getClients("/api/v1/clients", token.token)

    const keys = mocks.consume.mock.calls.map(([key]) => key)

    expect(keys).toEqual([expect.stringMatching(/^api\.v1\.ip:/), `api.v1.token:${token.id}`])
  })

  test("answers 429 when the token has spent its allowance", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    mocks.consume
      .mockResolvedValueOnce({ allowed: true, remaining: 10, resetAt: new Date() })
      .mockResolvedValueOnce({ allowed: false, remaining: 0, resetAt: new Date() })

    const response = await getClients("/api/v1/clients", token.token)

    expect(response.status).toBe(429)
    expect((await response.json()).error.code).toBe("rate_limited")
  })

  test("audits a refusal on the token's limit as the token acting for its creator", async () => {
    const { user, token } = await makeCaller("accountant", ["clients:read"])

    mocks.consume
      .mockResolvedValueOnce({ allowed: true, remaining: 10, resetAt: new Date() })
      .mockResolvedValueOnce({ allowed: false, remaining: 0, resetAt: new Date() })

    await getClients("/api/v1/clients", token.token)

    const entries = await database
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.event, "auth.rate_limit.tripped"))

    expect(entries).toEqual([
      expect.objectContaining({
        actorType: "api_token",
        actorId: token.id,
        onBehalfOfType: "user",
        onBehalfOfId: user.id,
        authMethod: "api_token",
        actorRoles: ["accountant"],
        metadata: { route: "/api/v1/clients", suppressedSincePreviousEntry: 0 }
      })
    ])
    expect(JSON.stringify(entries)).not.toContain(token.token)
  })

  test("publishes the token's own limit, what remains and when it resets", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    mocks.consume
      .mockResolvedValueOnce({ allowed: true, remaining: 250, resetAt: new Date() })
      .mockResolvedValueOnce({
        allowed: true,
        remaining: 87,
        resetAt: new Date(Date.now() + 30_000)
      })

    const response = await getClients("/api/v1/clients", token.token)

    expect(response.headers.get("RateLimit-Policy")).toBe('"token";q=120;w=60')
    expect(response.headers.get("RateLimit")).toMatch(/^"token";r=87;t=(29|30)$/)
    expect(response.headers.get("Retry-After")).toBeNull()
  })

  test("tells a token over its limit when to retry", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    mocks.consume
      .mockResolvedValueOnce({ allowed: true, remaining: 250, resetAt: new Date() })
      .mockResolvedValueOnce({
        allowed: false,
        remaining: 0,
        resetAt: new Date(Date.now() + 12_000)
      })

    const response = await getClients("/api/v1/clients", token.token)

    expect(response.headers.get("RateLimit")).toMatch(/^"token";r=0;t=(11|12)$/)
    expect(response.headers.get("Retry-After")).toMatch(/^(11|12)$/)
  })

  // The address backstop's counter is shared by every caller behind one egress address, so its
  // numbers would describe other integrations' traffic.
  test("publishes nothing about the shared per-address limit", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    mocks.consume.mockResolvedValueOnce({ allowed: false, remaining: 0, resetAt: new Date() })

    const response = await getClients("/api/v1/clients", token.token)

    expect(response.status).toBe(429)
    expect(response.headers.get("RateLimit")).toBeNull()
    expect(response.headers.get("RateLimit-Policy")).toBeNull()
    expect(response.headers.get("Retry-After")).toBeNull()
  })

  test("records when a token was last used", async () => {
    const { token } = await makeCaller("owner", ["clients:read"])

    await getClients("/api/v1/clients", token.token)

    const [row] = await database.select().from(apiTokens).where(eq(apiTokens.id, token.id))

    expect(row?.lastUsedAt).toBeInstanceOf(Date)
  })
})
