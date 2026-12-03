import { randomBytes } from "node:crypto"

import { cimd } from "@better-auth/cimd"
import { mcp } from "@better-auth/mcp"
import { type ClientMetadataResourceFetch } from "@better-auth/oauth-provider"

import { jwt } from "better-auth/plugins"

import { sql } from "drizzle-orm"
import { type PgTable } from "drizzle-orm/pg-core"

import { createLocalJWKSet, type JSONWebKeySet, type JWTPayload, jwtVerify } from "jose"

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest"

import { database } from "@/tests/integration/database"

import {
  buildPortalAuth,
  buildWorkforceAuth,
  PORTAL_BASE_PATH,
  SPIKE_BASE_URL,
  WORKFORCE_BASE_PATH
} from "./support/instances"
import { toS256Challenge } from "./support/mockOidcIdp"
import { signUpWithPassword } from "./support/passwordSignIn"
import { type AuthEndpoint, getRequest, postJson, type SignedIn } from "./support/requests"
import { createSpikeSchema, dropSpikeSchema, type SpikeTables } from "./support/spikeSchema"

const MCP_RESOURCE = `${SPIKE_BASE_URL}/api/mcp`
const ISSUER = `${SPIKE_BASE_URL}${WORKFORCE_BASE_PATH}`
const MCP_SCOPES = ["invoices:read", "invoices:write"]
const CEILING = ["invoices:read"]
const PROVIDER_SCOPES = ["openid", "profile", "email", "offline_access", ...MCP_SCOPES]
const CIMD_CLIENT_ID = "https://client.example.test/oauth/client-metadata.json"
const UNSERVED_CLIENT_ID = "https://client.example.test/oauth/unknown-client.json"
const CIMD_REDIRECT_URI = "https://client.example.test/oauth/callback"
const ADMINISTRATOR_EMAIL = "owner@remit.example"
const USER_EMAIL = "staff@remit.example"
const CIMD_CLIENT_METADATA = {
  client_id: CIMD_CLIENT_ID,
  client_name: "Example Assistant",
  redirect_uris: [CIMD_REDIRECT_URI],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none"
}
const REGISTRATION_DISABLED = {
  status: 403,
  body: { error: "access_denied", error_description: "Client registration is disabled" }
}
// One second past the 30 seconds `mcp()` sets as `refreshTokenReuseInterval` when none is given.
const PAST_REUSE_INTERVAL_MS = 31_000

type JsonResponse = {
  status: number
  body: Record<string, unknown>
}

type AuthorizationCode = {
  code: string
  codeVerifier: string
}

type ConfidentialClient = {
  clientId: string
  clientSecret: string
}

type ClientRow = {
  clientDiscoveryId: string | null
  clientCredentialsScopes: string[] | null
}

// The CIMD transport the application owns: it serves one client metadata document and refuses every
// other URL, so resolving a client never leaves the process.
function serveClientMetadata(metadataRequests: string[]): ClientMetadataResourceFetch {
  return async (input) => {
    const url = input instanceof Request ? input.url : input.toString()

    metadataRequests.push(url)

    if (url !== CIMD_CLIENT_ID) throw new Error(`No client metadata document at ${url}`)

    return Response.json(CIMD_CLIENT_METADATA)
  }
}

// `mcp()` builds its own `oauthProvider()` from the options it is given, so the provider's scopes
// and the client privileges are set here. They gate only the ceiling, behind an email allowlist
// standing in for an administrator role, so a non-administrator may create a client and only the
// `configure-client-credentials-scopes` check can refuse one with a ceiling.
function buildMcpAuth() {
  const metadataRequests: string[] = []
  const { auth, tables } = buildWorkforceAuth({
    plugins: [
      jwt(),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: MCP_RESOURCE,
        scopes: PROVIDER_SCOPES,
        clientPrivileges: ({ user, action }) =>
          action !== "configure-client-credentials-scopes" || user?.email === ADMINISTRATOR_EMAIL
      }),
      cimd({
        fetchClientMetadataResource: serveClientMetadata(metadataRequests),
        metadataProfile: "mcp-2026-07-28"
      })
    ]
  })

  return { auth, tables, metadataRequests }
}

type McpAuth = ReturnType<typeof buildMcpAuth>["auth"]

function requireTable(tables: SpikeTables, model: string): PgTable {
  const table = tables[model]

  if (!table) throw new Error(`No spike table for the model ${model}`)

  return table
}

async function toJsonResponse(response: Response): Promise<JsonResponse> {
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

async function requestToken(
  auth: AuthEndpoint,
  fields: Record<string, string>
): Promise<JsonResponse> {
  const response = await auth.handler(
    new Request(`${ISSUER}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields)
    })
  )

  return toJsonResponse(response)
}

function authorizePath(clientId: string, codeVerifier: string): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CIMD_REDIRECT_URI,
    scope: "invoices:read offline_access",
    state: "assistant-state",
    code_challenge: toS256Challenge(codeVerifier),
    code_challenge_method: "S256",
    resource: MCP_RESOURCE
  })

  return `${WORKFORCE_BASE_PATH}/oauth2/authorize?${query.toString()}`
}

// The browser leg of authorization code with PKCE: the authorize request sends the signed-in user to
// the consent page, the consent page accepts with the signed query it was given, and the answer
// redirects to the client with the code.
async function authorizeCimdClient(auth: AuthEndpoint, user: SignedIn): Promise<AuthorizationCode> {
  const codeVerifier = randomBytes(32).toString("base64url")
  const authorize = await auth.handler(
    getRequest(authorizePath(CIMD_CLIENT_ID, codeVerifier), user.cookies)
  )
  const consentUrl = new URL(authorize.headers.get("location") ?? "", SPIKE_BASE_URL)

  if (consentUrl.pathname !== "/consent") {
    throw new Error(`Authorization did not ask for consent: ${authorize.status} ${consentUrl.href}`)
  }

  const consent = await auth.handler(
    postJson(
      `${WORKFORCE_BASE_PATH}/oauth2/consent`,
      { accept: true, oauth_query: consentUrl.search.slice(1) },
      user.cookies
    )
  )
  const { url } = (await consent.json()) as { url: string }
  const code = new URL(url).searchParams.get("code")

  if (!code) throw new Error(`Consent returned no authorization code: ${url}`)

  return { code, codeVerifier }
}

function redeemCode(auth: AuthEndpoint, { code, codeVerifier }: AuthorizationCode) {
  return requestToken(auth, {
    grant_type: "authorization_code",
    client_id: CIMD_CLIENT_ID,
    code,
    code_verifier: codeVerifier,
    redirect_uri: CIMD_REDIRECT_URI,
    resource: MCP_RESOURCE
  })
}

function refreshTokens(auth: AuthEndpoint, refreshToken: unknown): Promise<JsonResponse> {
  if (typeof refreshToken !== "string") throw new Error("The token response has no refresh token")

  return requestToken(auth, {
    grant_type: "refresh_token",
    client_id: CIMD_CLIENT_ID,
    refresh_token: refreshToken
  })
}

// Verified against the instance's own JWKS endpoint, as a resource server outside the process would,
// with the issuer and the MCP resource as the expected audience.
async function verifyAccessToken(auth: AuthEndpoint, accessToken: unknown): Promise<JWTPayload> {
  if (typeof accessToken !== "string") throw new Error("The token response has no access token")

  const jwksResponse = await auth.handler(getRequest(`${WORKFORCE_BASE_PATH}/jwks`))
  const jwks = (await jwksResponse.json()) as JSONWebKeySet
  const { payload } = await jwtVerify(accessToken, createLocalJWKSet(jwks), {
    issuer: ISSUER,
    audience: MCP_RESOURCE
  })

  return payload
}

// The ceiling is set through the server-only API, and `clientPrivileges` decides who may set it;
// a client created without one has an empty ceiling.
async function createClientCredentialsClient(
  auth: McpAuth,
  caller: SignedIn,
  ceiling?: string[]
): Promise<ConfidentialClient> {
  const created = await auth.api.adminCreateOAuthClient({
    headers: caller.cookies,
    body: {
      client_name: "Nightly export",
      token_endpoint_auth_method: "client_secret_post",
      grant_types: ["client_credentials"],
      client_credentials_scopes: ceiling
    }
  })

  if (!created.client_secret) throw new Error("The created client has no secret")

  return { clientId: created.client_id, clientSecret: created.client_secret }
}

function requestClientCredentials(
  auth: AuthEndpoint,
  client: ConfidentialClient,
  scope: string
): Promise<JsonResponse> {
  return requestToken(auth, {
    grant_type: "client_credentials",
    client_id: client.clientId,
    client_secret: client.clientSecret,
    scope,
    resource: MCP_RESOURCE
  })
}

describe("the OAuth provider, MCP and CIMD on the workforce instance", () => {
  // Replaced before each test: the CIMD plugin keeps its metadata cache and its fetch pacing in
  // memory, which a table reset does not clear, so one instance would let a test resolve a client
  // from an earlier test's fetch.
  let instance = buildMcpAuth()
  const { tables } = instance
  const portal = buildPortalAuth()
  const oauthClientTable = requireTable(tables, "oauthClient")

  const findClients = async (): Promise<ClientRow[]> =>
    database.execute<ClientRow>(
      sql`SELECT "clientDiscoveryId", "clientCredentialsScopes" FROM ${oauthClientTable}`
    )

  beforeAll(async () => {
    await createSpikeSchema([tables, portal.tables])
    vi.stubGlobal("fetch", () => Promise.reject(new Error("The suite makes no network request")))
  })

  // `tests/integration/setup.ts` truncates only `public`, so the spike schema is reset here.
  beforeEach(async () => {
    const tableList = sql.join(
      [...Object.values(tables), ...Object.values(portal.tables)].map((table) => sql`${table}`),
      sql.raw(", ")
    )

    await database.execute(sql`TRUNCATE TABLE ${tableList} CASCADE`)
    instance = buildMcpAuth()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await dropSpikeSchema()
  })

  test("the protected-resource metadata names the MCP resource and the workforce issuer when a client discovers it", async () => {
    const { status, body } = await toJsonResponse(
      await instance.auth.handler(getRequest("/.well-known/oauth-protected-resource/api/mcp"))
    )

    expect(status).toBe(200)
    expect(body).toMatchObject({
      resource: MCP_RESOURCE,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: MCP_SCOPES
    })
  })

  test("the authorization-server metadata advertises S256 and CIMD and no registration endpoint when a client discovers it", async () => {
    const { status, body } = await toJsonResponse(
      await instance.auth.handler(
        getRequest(`/.well-known/oauth-authorization-server${WORKFORCE_BASE_PATH}`)
      )
    )

    expect(status).toBe(200)
    expect(body).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth2/authorize`,
      token_endpoint: `${ISSUER}/oauth2/token`,
      jwks_uri: `${ISSUER}/jwks`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true
    })
    expect(body).not.toHaveProperty("registration_endpoint")
  })

  test("a CIMD client completes authorization code with PKCE and receives an access token for the MCP resource when a signed-in user consents", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)
    const authorization = await authorizeCimdClient(instance.auth, user)

    const { status, body } = await redeemCode(instance.auth, authorization)

    expect(status).toBe(200)
    expect(await verifyAccessToken(instance.auth, body.access_token)).toMatchObject({
      aud: MCP_RESOURCE,
      sub: user.userId,
      azp: CIMD_CLIENT_ID,
      scope: "invoices:read offline_access"
    })
    expect(instance.metadataRequests).toEqual([CIMD_CLIENT_ID])
    expect(await findClients()).toEqual([
      { clientDiscoveryId: "cimd", clientCredentialsScopes: [] }
    ])
  })

  test("the code is refused when the PKCE verifier does not match the challenge", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)
    const authorization = await authorizeCimdClient(instance.auth, user)

    const { status, body } = await redeemCode(instance.auth, {
      ...authorization,
      codeVerifier: randomBytes(32).toString("base64url")
    })

    expect(status).toBe(400)
    expect(body).toMatchObject({
      error: "invalid_grant",
      error_description: "code verification failed"
    })
  })

  test("authorization is refused and creates no client when the transport serves no metadata document for the client id", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)
    const path = authorizePath(UNSERVED_CLIENT_ID, randomBytes(32).toString("base64url"))

    const { status, body } = await toJsonResponse(
      await instance.auth.handler(getRequest(path, user.cookies))
    )

    expect(status).toBe(400)
    expect(body).toMatchObject({ error: "invalid_client" })
    expect(instance.metadataRequests).toEqual([UNSERVED_CLIENT_ID])
    expect(await findClients()).toEqual([])
  })

  test("a refresh rotates the refresh token and keeps the MCP audience when the CIMD client refreshes", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)
    const issued = await redeemCode(instance.auth, await authorizeCimdClient(instance.auth, user))

    const { status, body } = await refreshTokens(instance.auth, issued.body.refresh_token)

    expect(status).toBe(200)
    expect(body.refresh_token).toEqual(expect.any(String))
    expect(body.refresh_token).not.toBe(issued.body.refresh_token)
    expect(await verifyAccessToken(instance.auth, body.access_token)).toMatchObject({
      sub: user.userId
    })
  })

  test("a rotated refresh token answers the same tokens again when it is presented within the reuse interval", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)
    const issued = await redeemCode(instance.auth, await authorizeCimdClient(instance.auth, user))
    const rotated = await refreshTokens(instance.auth, issued.body.refresh_token)

    const replayed = await refreshTokens(instance.auth, issued.body.refresh_token)

    expect(replayed).toEqual(rotated)
  })

  test("a rotated refresh token is refused and revokes its successor when it is presented after the reuse interval", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)
    const issued = await redeemCode(instance.auth, await authorizeCimdClient(instance.auth, user))
    const rotated = await refreshTokens(instance.auth, issued.body.refresh_token)

    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(Date.now() + PAST_REUSE_INTERVAL_MS)

    const replayed = await refreshTokens(instance.auth, issued.body.refresh_token)
    const successor = await refreshTokens(instance.auth, rotated.body.refresh_token)

    expect(replayed).toMatchObject({ status: 400, body: { error: "invalid_grant" } })
    expect(successor).toMatchObject({ status: 400, body: { error: "invalid_grant" } })
  })

  test("a client_credentials request within the administrator-set ceiling receives an access token for the MCP resource", async () => {
    const administrator = await signUpWithPassword(instance.auth, ADMINISTRATOR_EMAIL)
    const client = await createClientCredentialsClient(instance.auth, administrator, CEILING)

    const { status, body } = await requestClientCredentials(instance.auth, client, "invoices:read")

    expect(status).toBe(200)
    expect(await verifyAccessToken(instance.auth, body.access_token)).toMatchObject({
      aud: MCP_RESOURCE,
      sub: client.clientId,
      scope: "invoices:read"
    })
  })

  test("a client_credentials request is refused when it asks for a scope beyond the administrator-set ceiling", async () => {
    const administrator = await signUpWithPassword(instance.auth, ADMINISTRATOR_EMAIL)
    const client = await createClientCredentialsClient(instance.auth, administrator, CEILING)

    const { status, body } = await requestClientCredentials(instance.auth, client, "invoices:write")

    expect(status).toBe(400)
    expect(body).toMatchObject({
      error: "invalid_scope",
      error_description: "The following scopes are invalid: invoices:write"
    })
  })

  test("a client_credentials ceiling is refused and creates no client when a signed-in user who is not the administrator sets it", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)

    await expect(createClientCredentialsClient(instance.auth, user, CEILING)).rejects.toMatchObject(
      { statusCode: 401 }
    )
    expect(await findClients()).toEqual([])
  })

  test("a client_credentials client without a ceiling is created when a signed-in user who is not the administrator creates it", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)

    await createClientCredentialsClient(instance.auth, user)

    expect(await findClients()).toEqual([{ clientDiscoveryId: null, clientCredentialsScopes: [] }])
  })

  test("a CIMD client is refused the client_credentials grant", async () => {
    const { status, body } = await requestToken(instance.auth, {
      grant_type: "client_credentials",
      client_id: CIMD_CLIENT_ID,
      scope: "invoices:read",
      resource: MCP_RESOURCE
    })

    expect(status).toBe(400)
    expect(body).toMatchObject({ error: "unauthorized_client" })
  })

  test("dynamic client registration is refused for an anonymous and a signed-in caller when it is left at its default", async () => {
    const user = await signUpWithPassword(instance.auth, USER_EMAIL)
    const registration = {
      client_name: "Registered Assistant",
      redirect_uris: [CIMD_REDIRECT_URI],
      token_endpoint_auth_method: "none"
    }

    const responses = await Promise.all(
      [new Headers(), user.cookies].map(async (cookies) =>
        toJsonResponse(
          await instance.auth.handler(
            postJson(`${WORKFORCE_BASE_PATH}/oauth2/register`, registration, cookies)
          )
        )
      )
    )

    expect(responses).toEqual([REGISTRATION_DISABLED, REGISTRATION_DISABLED])
    expect(await findClients()).toEqual([])
  })

  test("the portal instance answers 404 for every OAuth and MCP endpoint", async () => {
    const authorizeQuery = new URLSearchParams({ client_id: CIMD_CLIENT_ID }).toString()
    const requests = [
      getRequest("/.well-known/oauth-protected-resource"),
      getRequest("/.well-known/oauth-protected-resource/api/mcp"),
      getRequest(`/.well-known/oauth-authorization-server${PORTAL_BASE_PATH}`),
      getRequest(`${PORTAL_BASE_PATH}/.well-known/oauth-authorization-server`),
      getRequest(`${PORTAL_BASE_PATH}/.well-known/openid-configuration`),
      getRequest(`${PORTAL_BASE_PATH}/jwks`),
      getRequest(`${PORTAL_BASE_PATH}/oauth2/authorize?${authorizeQuery}`),
      postJson(`${PORTAL_BASE_PATH}/oauth2/consent`, { accept: true }),
      postJson(`${PORTAL_BASE_PATH}/oauth2/token`, { grant_type: "client_credentials" }),
      postJson(`${PORTAL_BASE_PATH}/oauth2/register`, { redirect_uris: [CIMD_REDIRECT_URI] })
    ]

    const statuses = await Promise.all(
      requests.map(async (request) => [request.url, (await portal.auth.handler(request)).status])
    )

    expect(statuses).toEqual(requests.map((request) => [request.url, 404]))
  })
})
