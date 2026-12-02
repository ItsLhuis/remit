import { inflateRawSync } from "node:zlib"

import { sso } from "@better-auth/sso"

import { sql } from "drizzle-orm"
import { type PgTable } from "drizzle-orm/pg-core"

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"

import { database } from "@/tests/integration/database"

import { toCookieHeader } from "./support/cookies"
import { buildWorkforceAuth, SPIKE_BASE_URL } from "./support/instances"
import {
  createMockSamlIdp,
  MOCK_SAML_IDP_ENTITY_ID,
  MOCK_SAML_IDP_SSO_URL,
  type MockSamlIdp,
  type MockSamlUser,
  type SamlPostForm,
  type SamlResponseFault
} from "./support/mockSamlIdp"
import { createSpikeSchema, dropSpikeSchema, type SpikeTables } from "./support/spikeSchema"

const WORKFORCE_BASE_PATH = "/api/auth"
const PROVIDER_ID = "acme-saml"
const SP_ENTITY_ID = `${SPIKE_BASE_URL}/saml/${PROVIDER_ID}`
const ACS_URL = `${SPIKE_BASE_URL}${WORKFORCE_BASE_PATH}/sso/saml2/sp/acs/${PROVIDER_ID}`
const CALLBACK_URL = `${SPIKE_BASE_URL}/dashboard`
// Better Auth's own error page, where the relay state sends a refusal when sign-in names no error URL.
const ERROR_URL = `${SPIKE_BASE_URL}${WORKFORCE_BASE_PATH}/error`
const REGISTRANT = { email: "registrant@remit.example", password: "Correct-Horse-Battery-1" }
const EMPLOYEE: MockSamlUser = {
  nameId: "acme-employee-7",
  email: "employee@acme.example",
  displayName: "Acme Employee"
}

type LogEntry = { level: string; message: string }

type SamlAuth = ReturnType<typeof buildSamlAuth>["auth"]

// Every message the instance logs, so a refusal can be traced to the step that made it.
const logs: LogEntry[] = []

function buildSamlAuth(saml?: { allowIdpInitiated: boolean }) {
  return buildWorkforceAuth({
    plugins: [sso(saml ? { saml } : {})],
    options: {
      logger: {
        level: "debug",
        log: (level, message) => {
          logs.push({ level, message })
        }
      }
    }
  })
}

function requireTable(tables: SpikeTables, model: string): PgTable {
  const table = tables[model]

  if (!table) throw new Error(`No spike table for the model ${model}`)

  return table
}

// The registrant is a plain signed-up user with no organization or role: the plugin checks only for
// a session, and a provider registered without an organization belongs to that user.
async function registerProvider(auth: SamlAuth, idp: MockSamlIdp): Promise<void> {
  const { headers } = await auth.api.signUpEmail({
    body: { ...REGISTRANT, name: "Remit Registrant" },
    returnHeaders: true
  })

  await auth.api.registerSSOProvider({
    body: {
      providerId: PROVIDER_ID,
      issuer: SP_ENTITY_ID,
      domain: "acme.example",
      samlConfig: {
        entryPoint: idp.ssoUrl,
        idpMetadata: { metadata: idp.metadata },
        wantAssertionsSigned: true
      }
    },
    headers: toCookieHeader(headers)
  })
}

async function fetchServiceProviderMetadata(auth: SamlAuth): Promise<string> {
  const response = await auth.handler(
    new Request(
      `${SPIKE_BASE_URL}${WORKFORCE_BASE_PATH}/sso/saml2/sp/metadata?providerId=${PROVIDER_ID}`
    )
  )

  return response.text()
}

async function startSignIn(auth: SamlAuth): Promise<URL> {
  const response = await auth.handler(
    new Request(`${SPIKE_BASE_URL}${WORKFORCE_BASE_PATH}/sign-in/sso`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: SPIKE_BASE_URL },
      body: JSON.stringify({ email: EMPLOYEE.email, callbackURL: CALLBACK_URL })
    })
  )
  const body = (await response.json()) as { url: string }

  return new URL(body.url)
}

// The browser's cross-site POST from the IdP: it carries the IdP's origin and no Remit cookie.
function postToAcs(auth: SamlAuth, form: SamlPostForm): Promise<Response> {
  return auth.handler(
    new Request(ACS_URL, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: new URL(MOCK_SAML_IDP_ENTITY_ID).origin
      },
      body: new URLSearchParams(form)
    })
  )
}

async function signInAtIdp(
  auth: SamlAuth,
  idp: MockSamlIdp,
  fault?: SamlResponseFault
): Promise<SamlPostForm> {
  const signInUrl = await startSignIn(auth)
  const serviceProviderMetadata = await fetchServiceProviderMetadata(auth)

  return idp.answerAuthnRequest({ signInUrl, serviceProviderMetadata, user: EMPLOYEE, fault })
}

function setsSessionCookie(response: Response): boolean {
  return response.headers.getSetCookie().some((cookie) => cookie.includes(".session_token="))
}

function readRedirect(response: Response): URL {
  return new URL(response.headers.get("location") ?? "", SPIKE_BASE_URL)
}

function hasLogged(message: string): boolean {
  return logs.some((entry) => entry.message === message)
}

describe("SAML single sign-on on the workforce instance", () => {
  const { auth, tables } = buildSamlAuth()
  // Same plugins as `auth`, so it runs over the same `auth_spike` tables, created once from `tables`.
  const unsolicited = buildSamlAuth({ allowIdpInitiated: true })
  const userTable = requireTable(tables, "user")
  const accountTable = requireTable(tables, "account")
  const sessionTable = requireTable(tables, "session")
  const ssoProviderTable = requireTable(tables, "ssoProvider")
  let idp: MockSamlIdp

  const findEmployee = async (): Promise<{ id: string } | undefined> => {
    const rows = await database.execute<{ id: string }>(
      sql`SELECT id FROM ${userTable} WHERE email = ${EMPLOYEE.email}`
    )

    return rows[0]
  }

  const countSamlAccounts = (): Promise<number> =>
    database.$count(accountTable, sql`"providerId" = ${PROVIDER_ID}`)

  beforeAll(async () => {
    await createSpikeSchema([tables])
    idp = await createMockSamlIdp()
  })

  // `tests/integration/setup.ts` truncates only `public`, so the spike schema is reset here.
  beforeEach(async () => {
    const tableList = sql.join(
      Object.values(tables).map((table) => sql`${table}`),
      sql.raw(", ")
    )

    await database.execute(sql`TRUNCATE TABLE ${tableList} CASCADE`)
    logs.length = 0
  })

  afterAll(async () => {
    await dropSpikeSchema()
  })

  test("a SAML provider registers without an organization from the IdP metadata when a signed-in user registers it", async () => {
    await registerProvider(auth, idp)

    const providers = await database.execute<{
      organizationId: string | null
      issuer: string
      samlConfig: string
    }>(
      sql`SELECT "organizationId", issuer, "samlConfig" FROM ${ssoProviderTable}
        WHERE "providerId" = ${PROVIDER_ID}`
    )
    const [provider] = providers
    const serviceProviderMetadata = await fetchServiceProviderMetadata(auth)

    expect(providers).toHaveLength(1)
    expect(provider?.organizationId).toBeNull()
    expect(provider?.issuer).toBe(SP_ENTITY_ID)
    expect(JSON.parse(provider?.samlConfig ?? "{}")).toMatchObject({
      entryPoint: MOCK_SAML_IDP_SSO_URL,
      idpMetadata: { metadata: idp.metadata },
      wantAssertionsSigned: true
    })
    expect(serviceProviderMetadata).toContain(`entityID="${SP_ENTITY_ID}"`)
    expect(serviceProviderMetadata).toContain('WantAssertionsSigned="true"')
    expect(serviceProviderMetadata).toContain(`Location="${ACS_URL}"`)
  })

  test("sign-in redirects to the IdP with an AuthnRequest and a relay state when a user starts SAML SSO", async () => {
    await registerProvider(auth, idp)

    const signInUrl = await startSignIn(auth)
    const authnRequest = inflateRawSync(
      Buffer.from(signInUrl.searchParams.get("SAMLRequest") ?? "", "base64")
    ).toString()

    expect(`${signInUrl.origin}${signInUrl.pathname}`).toBe(MOCK_SAML_IDP_SSO_URL)
    expect(authnRequest).toMatch(/^<samlp:AuthnRequest /)
    expect(authnRequest).toContain(`AssertionConsumerServiceURL="${ACS_URL}"`)
    expect(authnRequest).toContain(`>${SP_ENTITY_ID}</saml:Issuer>`)
    expect(signInUrl.searchParams.get("RelayState")).toMatch(/^[\w-]{32}$/)
  })

  test("a signed response posted to the ACS endpoint creates a user, a linked account and a session", async () => {
    await registerProvider(auth, idp)

    const form = await signInAtIdp(auth, idp)
    const acs = await postToAcs(auth, form)
    const session = await auth.api.getSession({ headers: toCookieHeader(acs.headers) })
    const employee = await findEmployee()
    const accounts = await database.execute<{ accountId: string; userId: string }>(
      sql`SELECT "accountId", "userId" FROM ${accountTable} WHERE "providerId" = ${PROVIDER_ID}`
    )

    expect(acs.status).toBe(302)
    expect(acs.headers.get("location")).toBe(CALLBACK_URL)
    expect(setsSessionCookie(acs)).toBe(true)
    expect(session?.user.email).toBe(EMPLOYEE.email)
    expect(session?.user.name).toBe(EMPLOYEE.displayName)
    expect(employee?.id).toBe(session?.user.id)
    expect(accounts).toEqual([{ accountId: EMPLOYEE.nameId, userId: employee?.id }])
  })

  // The plugin swallows samlify's reason and answers every response samlify rejects with the same
  // generic error, so each fault changes exactly one thing against the success test above.
  test.each<{ fault: SamlResponseFault; description: string }>([
    { fault: "unsigned", description: "an unsigned response" },
    { fault: "foreign-certificate", description: "a response signed by another certificate" },
    {
      fault: "foreign-key",
      description: "a response signed by another key under the trusted certificate"
    },
    { fault: "foreign-audience", description: "a response for another audience" }
  ])(
    "$description is refused and creates no session when it is posted to the ACS endpoint",
    async ({ fault }) => {
      await registerProvider(auth, idp)

      const sessionsBefore = await database.$count(sessionTable)

      const form = await signInAtIdp(auth, idp, fault)
      const acs = await postToAcs(auth, form)
      const redirect = readRedirect(acs)

      expect(acs.status).toBe(302)
      expect(`${redirect.origin}${redirect.pathname}`).toBe(ERROR_URL)
      expect(redirect.searchParams.get("error")).toBe("saml_error")
      expect(redirect.searchParams.get("error_description")).toBe("Invalid SAML response")
      expect(hasLogged("SAML response validation failed")).toBe(true)
      expect(setsSessionCookie(acs)).toBe(false)
      expect(await findEmployee()).toBeUndefined()
      expect(await countSamlAccounts()).toBe(0)
      expect(await database.$count(sessionTable)).toBe(sessionsBefore)
    }
  )

  test("a replayed response is refused and creates no session when its AuthnRequest was already answered", async () => {
    await registerProvider(auth, idp)

    const form = await signInAtIdp(auth, idp)
    const accepted = await postToAcs(auth, form)
    const sessionsAfterSignIn = await database.$count(sessionTable)

    const replay = await postToAcs(auth, form)
    const redirect = readRedirect(replay)

    expect(setsSessionCookie(accepted)).toBe(true)
    expect(replay.status).toBe(302)
    expect(redirect.searchParams.get("error")).toBe("invalid_saml_response")
    expect(redirect.searchParams.get("error_description")).toBe("Unknown or expired request ID")
    expect(setsSessionCookie(replay)).toBe(false)
    expect(await database.$count(sessionTable)).toBe(sessionsAfterSignIn)
    expect(await countSamlAccounts()).toBe(1)
  })

  test("an IdP-initiated response is refused and creates no session when unsolicited responses are left at the default", async () => {
    await registerProvider(auth, idp)

    const form = idp.issueUnsolicitedResponse({
      serviceProviderMetadata: await fetchServiceProviderMetadata(auth),
      user: EMPLOYEE
    })
    const acs = await postToAcs(auth, form)
    const redirect = readRedirect(acs)

    expect(acs.status).toBe(302)
    expect(redirect.searchParams.get("error")).toBe("unsolicited_response")
    expect(redirect.searchParams.get("error_description")).toBe("IdP-initiated SSO not allowed")
    expect(setsSessionCookie(acs)).toBe(false)
    expect(await findEmployee()).toBeUndefined()
  })

  test("an IdP-initiated response creates a session when unsolicited responses are allowed", async () => {
    await registerProvider(unsolicited.auth, idp)

    const form = idp.issueUnsolicitedResponse({
      serviceProviderMetadata: await fetchServiceProviderMetadata(unsolicited.auth),
      user: EMPLOYEE
    })
    const acs = await postToAcs(unsolicited.auth, form)
    const session = await unsolicited.auth.api.getSession({
      headers: toCookieHeader(acs.headers)
    })

    expect(acs.status).toBe(302)
    expect(setsSessionCookie(acs)).toBe(true)
    expect(session?.user.email).toBe(EMPLOYEE.email)
  })

  test("a replayed IdP-initiated response is refused by its assertion ID when unsolicited responses are allowed", async () => {
    await registerProvider(unsolicited.auth, idp)

    const form = idp.issueUnsolicitedResponse({
      serviceProviderMetadata: await fetchServiceProviderMetadata(unsolicited.auth),
      user: EMPLOYEE
    })
    const accepted = await postToAcs(unsolicited.auth, form)
    const sessionsAfterSignIn = await database.$count(sessionTable)

    const replay = await postToAcs(unsolicited.auth, form)
    const redirect = readRedirect(replay)

    expect(setsSessionCookie(accepted)).toBe(true)
    expect(replay.status).toBe(302)
    expect(redirect.searchParams.get("error")).toBe("replay_detected")
    expect(redirect.searchParams.get("error_description")).toBe(
      "SAML assertion has already been used"
    )
    expect(setsSessionCookie(replay)).toBe(false)
    expect(await database.$count(sessionTable)).toBe(sessionsAfterSignIn)
  })
})
