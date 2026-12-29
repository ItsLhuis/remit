import { eq } from "drizzle-orm"

import { afterAll, describe, expect, test } from "vitest"

import { auth } from "@/lib/auth"

import { getRateLimitConnection } from "@/lib/rateLimit/connection"

import { members, organizations } from "@/database/schema"

import { database } from "@/tests/integration/database"

const PASSWORD = "OrganizationClosed123!"

afterAll(async () => {
  const connection = await getRateLimitConnection()

  connection.disconnect()
})

// Derived from the installed plugin, never a fixed list: each `auth.api` endpoint carries the path
// it is mounted at, so enabling a new organization route (teams, dynamic access control) makes this
// fail until the route is added to `disabledPaths` in lib/auth/index.ts.
const organizationEndpointPaths = Object.values(auth.api)
  .map((endpoint) => (endpoint as { path?: unknown }).path)
  .filter((path): path is string => typeof path === "string" && path.startsWith("/organization/"))

function readApiError(error: unknown): { statusCode: number | null; code: string | null } {
  const record = error as { statusCode?: unknown; body?: { code?: unknown } }

  return {
    statusCode: typeof record?.statusCode === "number" ? record.statusCode : null,
    code: typeof record?.body?.code === "string" ? record.body.code : null
  }
}

function toCookieHeader(headers: Headers): Headers {
  const cookie = headers
    .getSetCookie()
    .map((setCookie) => setCookie.split(";")[0])
    .join("; ")

  return new Headers({ cookie })
}

async function signUp(email: string): Promise<{ headers: Headers; userId: string }> {
  const result = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: "Instance Owner" },
    returnHeaders: true
  })

  return { headers: toCookieHeader(result.headers), userId: result.response.user.id }
}

async function handle(
  path: string,
  method: "GET" | "POST",
  body?: Record<string, unknown>
): Promise<Response> {
  return auth.handler(
    new Request(`http://localhost:3000/api/auth${path}`, {
      method,
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      ...(body ? { body: JSON.stringify(body) } : {})
    })
  )
}

describe("the organization routes are closed over HTTP", () => {
  test("every mounted organization endpoint is listed in disabledPaths", () => {
    const disabled = new Set(auth.options.disabledPaths ?? [])

    expect(organizationEndpointPaths.length).toBeGreaterThan(0)
    expect(organizationEndpointPaths).toContain("/organization/create")
    expect(organizationEndpointPaths.filter((path) => !disabled.has(path))).toEqual([])
  })

  test("create, delete and a read route each answer 404 over HTTP", async () => {
    const create = await handle("/organization/create", "POST", {
      name: "Blocked",
      slug: "blocked"
    })
    const remove = await handle("/organization/delete", "POST", { organizationId: "blocked" })
    const list = await handle("/organization/list", "GET")

    expect([create.status, remove.status, list.status]).toEqual([404, 404, 404])
  })

  test("path variants of a closed route are refused too", async () => {
    // Trailing slash, doubled slash, percent-encoding and a different case must not slip past the
    // closure into the handler: each must answer 404 like the canonical path.
    const variants = [
      "/organization/create/",
      "/organization//create",
      "//organization/create",
      "/organization/%63reate",
      "/Organization/Create"
    ]

    const statuses = await Promise.all(
      variants.map((path) => handle(path, "POST", { name: "Variant", slug: "variant" }))
    ).then((responses) => responses.map((response) => response.status))

    expect(statuses).toEqual(variants.map(() => 404))
    expect(await database.select().from(organizations)).toEqual([])
  })

  test("a session-bearing server create is refused with 403", async () => {
    const { headers } = await signUp("stranger@example.test")

    let caught: unknown

    try {
      await auth.api.createOrganization({
        headers,
        body: { name: "Stranger Co", slug: "stranger-co" }
      })
    } catch (error) {
      caught = error
    }

    expect(readApiError(caught)).toEqual({
      statusCode: 403,
      code: "YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION"
    })
    expect(await database.select().from(organizations)).toEqual([])
  })

  test("the system-action path creates the one organization and its owner membership", async () => {
    const { userId } = await signUp("owner@example.test")

    const organization = await auth.api.createOrganization({
      body: { name: "Studio Remit", slug: "studio-remit", userId }
    })

    const membership = await database
      .select({ userId: members.userId, role: members.role })
      .from(members)
      .where(eq(members.userId, userId))

    expect(organization?.id).toBeTruthy()
    expect(membership).toEqual([{ userId, role: "owner" }])
  })

  test("deletion is refused because it is disabled server-side", async () => {
    const { headers, userId } = await signUp("owner@example.test")

    const organization = await auth.api.createOrganization({
      body: { name: "Studio Remit", slug: "studio-remit", userId }
    })

    let caught: unknown

    try {
      await auth.api.deleteOrganization({ headers, body: { organizationId: organization.id } })
    } catch (error) {
      caught = error
    }

    expect(readApiError(caught)).toEqual({
      statusCode: 404,
      code: "ORGANIZATION_DELETION_DISABLED"
    })
    expect(await database.select().from(organizations)).toHaveLength(1)
  })
})
