import { sso } from "@better-auth/sso"

import { type User } from "better-auth"

import { sql } from "drizzle-orm"
import { pgSchema, type PgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core"

import { setupServer } from "msw/node"

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest"

import { database } from "@/tests/integration/database"

import { toCookieHeader } from "./support/cookies"
import { buildWorkforceAuth, SPIKE_BASE_URL } from "./support/instances"
import {
  createMockOidcIdp,
  type IdTokenFault,
  MOCK_IDP_ISSUER,
  type MockIdpUser,
  type MockOidcIdp,
  toS256Challenge
} from "./support/mockOidcIdp"
import {
  createSpikeSchema,
  dropSpikeSchema,
  SPIKE_SCHEMA_NAME,
  type SpikeTables
} from "./support/spikeSchema"

const WORKFORCE_BASE_PATH = "/api/auth"
const PROVIDER_ID = "acme-oidc"
const CALLBACK_URL = `${SPIKE_BASE_URL}/dashboard`
const REGISTRANT = { email: "registrant@remit.example", password: "Correct-Horse-Battery-1" }
const EMPLOYEE: MockIdpUser = {
  sub: "acme-employee-7",
  email: "employee@acme.example",
  name: "Acme Employee",
  groups: ["acme-finance", "acme-everyone"]
}
// The Remit side of the mapping: an IdP group grants a Remit role, any other group grants nothing.
const REMIT_ROLE_BY_GROUP = new Map([
  ["acme-finance", "accountant"],
  ["acme-administrators", "owner"]
])

// A test-owned grant table, in the spike schema so dropping it removes this too.
const roleGrants = pgSchema(SPIKE_SCHEMA_NAME).table(
  "sso_role_grant",
  {
    userId: uuid("userId").notNull(),
    role: text("role").notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.role] })]
)

type SsoAuth = ReturnType<typeof buildSsoAuth>["auth"]

type SignInStart = {
  authorizationUrl: URL
  cookies: Headers
}

// `provisionUser` receives the profile the plugin maps from the ID token, which carries the groups
// claim only because the provider is registered with `mapping.extraFields.groups`.
async function grantRolesFromGroups({
  user,
  userInfo
}: {
  user: User
  userInfo: Record<string, unknown>
}): Promise<void> {
  const groups = Array.isArray(userInfo.groups) ? userInfo.groups : []
  const roles = groups.flatMap((group) => {
    const role = typeof group === "string" ? REMIT_ROLE_BY_GROUP.get(group) : undefined

    return role ? [role] : []
  })

  if (roles.length === 0) return

  await database.insert(roleGrants).values(roles.map((role) => ({ userId: user.id, role })))
}

// The IdP origin is listed in `trustedOrigins` because the plugin fetches a discovery document only
// from a trusted origin; trusting it also skips the DNS lookup the plugin runs before fetching from
// an untrusted host, so no request leaves the process.
function buildSsoAuth() {
  return buildWorkforceAuth({
    plugins: [sso({ provisionUser: grantRolesFromGroups })],
    options: { trustedOrigins: [MOCK_IDP_ISSUER] }
  })
}

function requireTable(tables: SpikeTables, model: string): PgTable {
  const table = tables[model]

  if (!table) throw new Error(`No spike table for the model ${model}`)

  return table
}

// The registrant is a plain signed-up user with no organization or role: the plugin checks only for
// a session, and a provider registered without an organization belongs to that user.
async function registerProvider(auth: SsoAuth, idp: MockOidcIdp): Promise<void> {
  const { headers } = await auth.api.signUpEmail({
    body: { ...REGISTRANT, name: "Remit Registrant" },
    returnHeaders: true
  })

  await auth.api.registerSSOProvider({
    body: {
      providerId: PROVIDER_ID,
      issuer: idp.issuer,
      domain: "acme.example",
      oidcConfig: {
        clientId: idp.clientId,
        clientSecret: idp.clientSecret,
        pkce: true,
        mapping: { extraFields: { groups: "groups" } }
      }
    },
    headers: toCookieHeader(headers)
  })
}

async function startSignIn(auth: SsoAuth, email: string): Promise<SignInStart> {
  const response = await auth.handler(
    postJson(`${WORKFORCE_BASE_PATH}/sign-in/sso`, { email, callbackURL: CALLBACK_URL })
  )
  const body = (await response.json()) as { url: string }

  return { authorizationUrl: new URL(body.url), cookies: toCookieHeader(response.headers) }
}

// The browser's visit to the IdP: the mock signs the user in and redirects back with a code.
async function authorizeAtIdp(authorizationUrl: URL): Promise<URL> {
  const response = await fetch(authorizationUrl, { redirect: "manual" })
  const location = response.headers.get("location")

  if (!location) throw new Error(`The IdP answered ${response.status} without a redirect`)

  return new URL(location)
}

async function completeSignIn(
  auth: SsoAuth,
  email: string
): Promise<{ signIn: SignInStart; callback: Response }> {
  const signIn = await startSignIn(auth, email)
  const callbackUrl = await authorizeAtIdp(signIn.authorizationUrl)
  const callback = await auth.handler(new Request(callbackUrl, { headers: signIn.cookies }))

  return { signIn, callback }
}

function setsSessionCookie(response: Response): boolean {
  return response.headers.getSetCookie().some((cookie) => cookie.includes(".session_token="))
}

function postJson(path: string, body: Record<string, unknown>): Request {
  return new Request(`${SPIKE_BASE_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: SPIKE_BASE_URL },
    body: JSON.stringify(body)
  })
}

describe("OIDC single sign-on on the workforce instance", () => {
  const server = setupServer()
  const { auth, tables } = buildSsoAuth()
  const userTable = requireTable(tables, "user")
  const accountTable = requireTable(tables, "account")
  const sessionTable = requireTable(tables, "session")
  const ssoProviderTable = requireTable(tables, "ssoProvider")

  const useIdp = async (idTokenFault?: IdTokenFault): Promise<MockOidcIdp> => {
    const idp = await createMockOidcIdp({ users: [EMPLOYEE], idTokenFault })

    server.use(...idp.handlers)

    return idp
  }

  const findEmployee = async (): Promise<{ id: string } | undefined> => {
    const rows = await database.execute<{ id: string }>(
      sql`SELECT id FROM ${userTable} WHERE email = ${EMPLOYEE.email}`
    )

    return rows[0]
  }

  beforeAll(async () => {
    await createSpikeSchema([tables, { sso_role_grant: roleGrants }])
    server.listen({ onUnhandledRequest: "error" })
  })

  // `tests/integration/setup.ts` truncates only `public`, so the spike schema is reset here.
  beforeEach(async () => {
    const tableList = sql.join(
      [...Object.values(tables), roleGrants].map((table) => sql`${table}`),
      sql.raw(", ")
    )

    await database.execute(sql`TRUNCATE TABLE ${tableList} CASCADE`)
  })

  afterEach(() => {
    server.resetHandlers()
  })

  afterAll(async () => {
    server.close()
    await dropSpikeSchema()
  })

  test("a provider registers without an organization from the IdP discovery document when a signed-in user registers it", async () => {
    const idp = await useIdp()

    await registerProvider(auth, idp)

    const providers = await database.execute<{
      organizationId: string | null
      domain: string
      oidcConfig: string
    }>(
      sql`SELECT "organizationId", domain, "oidcConfig" FROM ${ssoProviderTable}
        WHERE "providerId" = ${PROVIDER_ID}`
    )
    const [provider] = providers

    expect(providers).toHaveLength(1)
    expect(provider?.organizationId).toBeNull()
    expect(provider?.domain).toBe("acme.example")
    expect(JSON.parse(provider?.oidcConfig ?? "{}")).toMatchObject({
      issuer: MOCK_IDP_ISSUER,
      authorizationEndpoint: `${MOCK_IDP_ISSUER}/authorize`,
      tokenEndpoint: `${MOCK_IDP_ISSUER}/token`,
      jwksEndpoint: `${MOCK_IDP_ISSUER}/jwks`,
      pkce: true
    })
  })

  test("sign-in redirects to the IdP with a state and an S256 PKCE challenge when a user starts SSO", async () => {
    const idp = await useIdp()

    await registerProvider(auth, idp)

    const { authorizationUrl, cookies } = await startSignIn(auth, EMPLOYEE.email)
    const query = authorizationUrl.searchParams

    expect(`${authorizationUrl.origin}${authorizationUrl.pathname}`).toBe(
      `${MOCK_IDP_ISSUER}/authorize`
    )
    expect(query.get("client_id")).toBe(idp.clientId)
    expect(query.get("redirect_uri")).toBe(
      `${SPIKE_BASE_URL}${WORKFORCE_BASE_PATH}/sso/callback/${PROVIDER_ID}`
    )
    expect(query.get("state")).toMatch(/^[\w-]{32}$/)
    expect(query.get("code_challenge_method")).toBe("S256")
    expect(query.get("code_challenge")).toMatch(/^[\w-]{43}$/)
    expect(cookies.get("cookie")).toContain(".state=")
  })

  test("the callback creates a user, a linked account and a session when the IdP returns a valid ID token", async () => {
    const idp = await useIdp()

    await registerProvider(auth, idp)

    const { callback } = await completeSignIn(auth, EMPLOYEE.email)
    const session = await auth.api.getSession({ headers: toCookieHeader(callback.headers) })
    const employee = await findEmployee()
    const accounts = await database.execute<{ accountId: string; userId: string }>(
      sql`SELECT "accountId", "userId" FROM ${accountTable} WHERE "providerId" = ${PROVIDER_ID}`
    )

    expect(callback.status).toBe(302)
    expect(callback.headers.get("location")).toBe(CALLBACK_URL)
    expect(setsSessionCookie(callback)).toBe(true)
    expect(session?.user.email).toBe(EMPLOYEE.email)
    expect(employee?.id).toBe(session?.user.id)
    expect(accounts).toEqual([{ accountId: EMPLOYEE.sub, userId: employee?.id }])
  })

  test("the token endpoint receives the PKCE verifier of the challenge when the callback exchanges the code", async () => {
    const idp = await useIdp()

    await registerProvider(auth, idp)

    const { signIn } = await completeSignIn(auth, EMPLOYEE.email)
    const [tokenRequest] = idp.tokenRequests

    expect(idp.tokenRequests).toHaveLength(1)
    expect(tokenRequest?.codeVerifier).toMatch(/^[\w-]{43,128}$/)
    expect(toS256Challenge(tokenRequest?.codeVerifier ?? "")).toBe(
      signIn.authorizationUrl.searchParams.get("code_challenge")
    )
  })

  test("IdP groups map to a Remit role when a user signs in by SSO for the first time", async () => {
    const idp = await useIdp()

    await registerProvider(auth, idp)
    await completeSignIn(auth, EMPLOYEE.email)

    const employee = await findEmployee()
    const grants = await database.select().from(roleGrants)

    expect(grants).toEqual([{ userId: employee?.id, role: "accountant" }])
  })

  // The plugin sends no nonce, so the state and the PKCE verifier alone bind a code to the browser
  // that started the sign-in.
  test("the callback is refused and creates no session when its state does not match the sign-in's state cookie", async () => {
    const idp = await useIdp()

    await registerProvider(auth, idp)

    const browserSignIn = await startSignIn(auth, EMPLOYEE.email)
    const foreignSignIn = await startSignIn(auth, EMPLOYEE.email)
    const foreignCallbackUrl = await authorizeAtIdp(foreignSignIn.authorizationUrl)

    const callback = await auth.handler(
      new Request(foreignCallbackUrl, { headers: browserSignIn.cookies })
    )
    const redirect = new URL(callback.headers.get("location") ?? "")

    expect(browserSignIn.cookies.get("cookie")).toContain(".state=")
    expect(browserSignIn.authorizationUrl.searchParams.get("state")).not.toBe(
      foreignSignIn.authorizationUrl.searchParams.get("state")
    )
    expect(callback.status).toBe(302)
    expect(redirect.searchParams.get("error")).toBe("state_mismatch")
    expect(setsSessionCookie(callback)).toBe(false)
    expect(idp.tokenRequests).toHaveLength(0)
    expect(await findEmployee()).toBeUndefined()
  })

  test.each<{ idTokenFault: IdTokenFault; description: string }>([
    { idTokenFault: "foreign-key", description: "signed by another key" },
    { idTokenFault: "foreign-audience", description: "issued for another audience" }
  ])(
    "an ID token $description is refused and creates no session when the callback completes",
    async ({ idTokenFault }) => {
      const idp = await useIdp(idTokenFault)

      await registerProvider(auth, idp)

      const sessionsBefore = await database.$count(sessionTable)

      const { callback } = await completeSignIn(auth, EMPLOYEE.email)
      const redirect = new URL(callback.headers.get("location") ?? "")

      expect(callback.status).toBe(302)
      expect(redirect.searchParams.get("error")).toBe("invalid_provider")
      expect(redirect.searchParams.get("error_description")).toBe("token_not_verified")
      expect(idp.jwksRequests.length).toBeGreaterThan(0)
      expect(setsSessionCookie(callback)).toBe(false)
      expect(await findEmployee()).toBeUndefined()
      expect(await database.$count(accountTable, sql`"providerId" = ${PROVIDER_ID}`)).toBe(0)
      expect(await database.$count(sessionTable)).toBe(sessionsBefore)
      expect(await database.$count(roleGrants)).toBe(0)
    }
  )
})
