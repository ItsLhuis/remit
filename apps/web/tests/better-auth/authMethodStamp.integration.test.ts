import { sso } from "@better-auth/sso"

import { sql } from "drizzle-orm"
import { type PgTable } from "drizzle-orm/pg-core"

import { setupServer } from "msw/node"

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest"

import { generateTotpCode } from "@/tests/e2e/support/totp"
import { database } from "@/tests/integration/database"

import { type AuthMethod, authMethodStamp } from "./support/authMethodStamp"
import { toCookieHeader, withResponseCookies } from "./support/cookies"
import {
  buildPortalAuth,
  buildWorkforceAuth,
  PORTAL_BASE_PATH,
  SPIKE_BASE_URL,
  WORKFORCE_BASE_PATH
} from "./support/instances"
import { createMockOidcIdp, MOCK_IDP_ISSUER, type MockIdpUser } from "./support/mockOidcIdp"
import { createMockSamlIdp, type MockSamlUser } from "./support/mockSamlIdp"
import { registerPasskey, signInWithPasskey } from "./support/passkeyCeremonies"
import {
  signInWithPassword,
  signUpWithPassword,
  WORKFORCE_PASSWORD
} from "./support/passwordSignIn"
import { signInByEmailOtp, signInByMagicLink } from "./support/portalSignIn"
import { type AuthEndpoint, postJson, type SignedIn } from "./support/requests"
import { createSpikeSchema, dropSpikeSchema, type SpikeTables } from "./support/spikeSchema"
import {
  completeOidcSignIn,
  postToAcs,
  signInAtSamlIdp,
  SSO_CALLBACK_URL
} from "./support/ssoSignIn"

const OIDC_PROVIDER_ID = "acme-oidc"
const SAML_PROVIDER_ID = "globex-saml"
const STAFF_EMAIL = "staff@remit.example"
const CONTACT_EMAIL = "contact@client.example"
const REGISTRANT_EMAIL = "registrant@remit.example"
const OIDC_EMPLOYEE: MockIdpUser = {
  sub: "acme-employee-7",
  email: "employee@acme.example",
  name: "Acme Employee",
  groups: []
}
const SAML_EMPLOYEE: MockSamlUser = {
  nameId: "globex-employee-9",
  email: "employee@globex.example",
  displayName: "Globex Employee"
}

type TotpEnrolment = {
  secret: string
  backupCodes: string[]
  cookies: Headers
}

type VerificationMail = {
  email: string
  url: string
}

const verificationMails: VerificationMail[] = []

// `@simplewebauthn/server`, which the passkey plugin and the software authenticator load, brings
// `@peculiar/x509` 1, whose algorithms join the `tsyringe` container `@peculiar/x509` 3 shares;
// `resolveAll` returns them in load order, and x509 3 then serializes a certificate with x509 1's
// ASN.1 classes and throws. The SAML IdP's certificates are therefore made before either loads.
const samlIdp = await createMockSamlIdp()
const { passkey } = await import("@better-auth/passkey")
const { createSoftwareAuthenticator } = await import("./support/softwareAuthenticator")

// The workforce instance with every sign-in path it offers; the IdP origin is trusted so the SSO
// plugin fetches the OIDC discovery document from the mock.
function buildStampedWorkforceAuth(options: { autoSignInAfterVerification?: boolean } = {}) {
  return buildWorkforceAuth({
    plugins: [
      passkey({ rpID: "localhost", rpName: "Remit", origin: SPIKE_BASE_URL }),
      sso(),
      authMethodStamp()
    ],
    options: {
      trustedOrigins: [MOCK_IDP_ISSUER],
      emailVerification: {
        autoSignInAfterVerification: options.autoSignInAfterVerification ?? false,
        sendVerificationEmail: async ({ user, url }) => {
          verificationMails.push({ email: user.email, url })
        }
      }
    }
  })
}

type StampedWorkforceAuth = ReturnType<typeof buildStampedWorkforceAuth>["auth"]

function requireTable(tables: SpikeTables, model: string): PgTable {
  const table = tables[model]

  if (!table) throw new Error(`No spike table for the model ${model}`)

  return table
}

// The session cookie carries `<token>.<signature>`, and the token is the row's `token` column.
function readSessionToken(cookies: Headers): string {
  const pair = (cookies.get("cookie") ?? "")
    .split("; ")
    .find((candidate) => candidate.includes(".session_token="))
  const token = decodeURIComponent(pair?.slice(pair.indexOf("=") + 1) ?? "").split(".")[0]

  if (!token) throw new Error("The cookies carry no session token")

  return token
}

async function readStamp(sessionTable: PgTable, cookies: Headers): Promise<string | null> {
  const rows = await database.execute<{ authMethod: string | null }>(
    sql`SELECT "authMethod" FROM ${sessionTable} WHERE token = ${readSessionToken(cookies)}`
  )
  const [row] = rows

  if (!row) throw new Error("No session row for the cookies")

  return row.authMethod
}

// Better Auth types a plugin's session fields only from a tuple of plugins, and the harness spreads
// the extra plugins into an array, so `getSession`'s session type does not name the stamp.
function readAuthMethod(session: object | undefined): unknown {
  return session && "authMethod" in session ? session.authMethod : undefined
}

function setsSessionCookie(response: Response): boolean {
  return response.headers.getSetCookie().some((cookie) => cookie.includes(".session_token="))
}

async function enrolTotp(auth: AuthEndpoint, signedIn: SignedIn): Promise<TotpEnrolment> {
  const enable = await auth.handler(
    postJson(
      `${WORKFORCE_BASE_PATH}/two-factor/enable`,
      { password: WORKFORCE_PASSWORD },
      signedIn.cookies
    )
  )
  const { totpURI, backupCodes } = (await enable.json()) as {
    totpURI: string
    backupCodes: string[]
  }
  const secret = new URL(totpURI).searchParams.get("secret")

  if (!secret) throw new Error("Better Auth returned a TOTP URI with no secret parameter")

  const verify = await auth.handler(
    postJson(
      `${WORKFORCE_BASE_PATH}/two-factor/verify-totp`,
      { code: generateTotpCode(secret) },
      signedIn.cookies
    )
  )

  return { secret, backupCodes, cookies: withResponseCookies(signedIn.cookies, verify.headers) }
}

// The password step of a sign-in for a user with a second factor: Better Auth deletes the session
// it created and answers with the two-factor challenge cookie instead.
async function startSecondFactorSignIn(auth: AuthEndpoint, email: string): Promise<Headers> {
  const response = await signInWithPassword(auth, email)
  const body = (await response.json()) as { twoFactorRedirect?: boolean }

  if (!body.twoFactorRedirect) throw new Error("The sign-in asked for no second factor")

  return toCookieHeader(response.headers)
}

async function completeSecondFactor(
  auth: AuthEndpoint,
  route: "verify-totp" | "verify-backup-code",
  code: string,
  challengeCookies: Headers
): Promise<Headers> {
  const response = await auth.handler(
    postJson(`${WORKFORCE_BASE_PATH}/two-factor/${route}`, { code }, challengeCookies)
  )

  if (!setsSessionCookie(response)) {
    throw new Error(`/two-factor/${route} answered ${response.status} with no session`)
  }

  return toCookieHeader(response.headers)
}

async function requestVerificationLink(auth: AuthEndpoint, email: string): Promise<string> {
  await auth.handler(postJson(`${WORKFORCE_BASE_PATH}/send-verification-email`, { email }))

  const mail = verificationMails.findLast((sent) => sent.email === email)

  if (!mail) throw new Error(`No verification email was sent to ${email}`)

  return mail.url
}

async function signUpRegistrant(auth: StampedWorkforceAuth): Promise<Headers> {
  const { headers } = await auth.api.signUpEmail({
    body: { email: REGISTRANT_EMAIL, password: WORKFORCE_PASSWORD, name: "Remit Registrant" },
    returnHeaders: true
  })

  return toCookieHeader(headers)
}

describe("the auth_method stamp on both Better Auth instances", () => {
  const server = setupServer()
  const workforce = buildStampedWorkforceAuth()
  const portal = buildPortalAuth({ plugins: [authMethodStamp()] })
  const allTables = { ...workforce.tables, ...portal.tables }
  const workforceSessions = requireTable(workforce.tables, "session")
  const portalSessions = requireTable(portal.tables, "portal_session")

  beforeAll(async () => {
    await createSpikeSchema([workforce.tables, portal.tables])
    server.listen({ onUnhandledRequest: "error" })
  })

  // `tests/integration/setup.ts` truncates only `public`, so the spike schema is reset here.
  beforeEach(async () => {
    const tableList = sql.join(
      Object.values(allTables).map((table) => sql`${table}`),
      sql.raw(", ")
    )

    await database.execute(sql`TRUNCATE TABLE ${tableList} CASCADE`)
    verificationMails.length = 0
  })

  afterEach(() => {
    server.resetHandlers()
    vi.useRealTimers()
  })

  afterAll(async () => {
    server.close()
    await dropSpikeSchema()
  })

  test("the workforce session is stamped password when a user signs in with a password", async () => {
    await signUpWithPassword(workforce.auth, STAFF_EMAIL)

    const response = await signInWithPassword(workforce.auth, STAFF_EMAIL)

    expect(response.status).toBe(200)
    expect(await readStamp(workforceSessions, toCookieHeader(response.headers))).toBe("password")
  })

  test("the workforce session is stamped password_totp when a password sign-in is completed with a TOTP code", async () => {
    const staff = await signUpWithPassword(workforce.auth, STAFF_EMAIL)
    const { secret } = await enrolTotp(workforce.auth, staff)
    const challenge = await startSecondFactorSignIn(workforce.auth, STAFF_EMAIL)

    const cookies = await completeSecondFactor(
      workforce.auth,
      "verify-totp",
      generateTotpCode(secret),
      challenge
    )

    expect(await readStamp(workforceSessions, cookies)).toBe("password_totp")
  })

  test("the workforce session is stamped password_backup_code when a password sign-in is completed with a backup code", async () => {
    const staff = await signUpWithPassword(workforce.auth, STAFF_EMAIL)
    const { backupCodes } = await enrolTotp(workforce.auth, staff)
    const challenge = await startSecondFactorSignIn(workforce.auth, STAFF_EMAIL)

    const cookies = await completeSecondFactor(
      workforce.auth,
      "verify-backup-code",
      backupCodes[0] ?? "",
      challenge
    )

    expect(await readStamp(workforceSessions, cookies)).toBe("password_backup_code")
  })

  test("the workforce session is stamped passkey when a user signs in with a passkey", async () => {
    const authenticator = createSoftwareAuthenticator({ rpID: "localhost", origin: SPIKE_BASE_URL })
    const staff = await signUpWithPassword(workforce.auth, STAFF_EMAIL)
    const endpoint = { basePath: WORKFORCE_BASE_PATH, handler: workforce.auth.handler }
    const registration = await registerPasskey(endpoint, staff.cookies, authenticator, true)

    const response = await signInWithPasskey(endpoint, authenticator, true)

    expect(registration.status).toBe(200)
    expect(response.status).toBe(200)
    expect(await readStamp(workforceSessions, toCookieHeader(response.headers))).toBe("passkey")
  })

  test("the workforce session is stamped sso_oidc when a user signs in through an OIDC provider", async () => {
    const idp = await createMockOidcIdp({ users: [OIDC_EMPLOYEE] })

    server.use(...idp.handlers)
    await workforce.auth.api.registerSSOProvider({
      body: {
        providerId: OIDC_PROVIDER_ID,
        issuer: idp.issuer,
        domain: "acme.example",
        oidcConfig: { clientId: idp.clientId, clientSecret: idp.clientSecret, pkce: true }
      },
      headers: await signUpRegistrant(workforce.auth)
    })

    const { callback } = await completeOidcSignIn(workforce.auth, OIDC_EMPLOYEE.email)

    expect(callback.headers.get("location")).toBe(SSO_CALLBACK_URL)
    expect(await readStamp(workforceSessions, toCookieHeader(callback.headers))).toBe("sso_oidc")
  })

  test("the workforce session is stamped sso_saml when a user signs in through a SAML provider", async () => {
    await workforce.auth.api.registerSSOProvider({
      body: {
        providerId: SAML_PROVIDER_ID,
        issuer: `${SPIKE_BASE_URL}/saml/${SAML_PROVIDER_ID}`,
        domain: "globex.example",
        samlConfig: {
          entryPoint: samlIdp.ssoUrl,
          idpMetadata: { metadata: samlIdp.metadata },
          wantAssertionsSigned: true
        }
      },
      headers: await signUpRegistrant(workforce.auth)
    })

    const form = await signInAtSamlIdp(workforce.auth, {
      providerId: SAML_PROVIDER_ID,
      idp: samlIdp,
      user: SAML_EMPLOYEE
    })
    const acs = await postToAcs(workforce.auth, SAML_PROVIDER_ID, form)

    expect(acs.headers.get("location")).toBe(SSO_CALLBACK_URL)
    expect(await readStamp(workforceSessions, toCookieHeader(acs.headers))).toBe("sso_saml")
  })

  test("the portal session is stamped email_otp when a contact signs in with an email code", async () => {
    const contact = await signInByEmailOtp(portal, CONTACT_EMAIL)

    expect(await readStamp(portalSessions, contact.cookies)).toBe("email_otp")
  })

  test("the portal session is stamped magic_link when a contact follows a magic link", async () => {
    const cookies = await signInByMagicLink(portal, CONTACT_EMAIL)

    expect(await readStamp(portalSessions, cookies)).toBe("magic_link")
  })

  test("the stamp stays password when the sign-in body names another method", async () => {
    await signUpWithPassword(workforce.auth, STAFF_EMAIL)

    const response = await signInWithPassword(workforce.auth, STAFF_EMAIL, {
      authMethod: "sso_saml"
    })

    expect(response.status).toBe(200)
    expect(await readStamp(workforceSessions, toCookieHeader(response.headers))).toBe("password")
  })

  test.each<{ instance: "workforce" | "portal"; stamp: AuthMethod }>([
    { instance: "workforce", stamp: "password" },
    { instance: "portal", stamp: "email_otp" }
  ])(
    "a session update is refused and leaves the stamp on the $instance instance when it names another method",
    async ({ instance, stamp }) => {
      const signedIn =
        instance === "workforce"
          ? await signUpWithPassword(workforce.auth, STAFF_EMAIL)
          : await signInByEmailOtp(portal, CONTACT_EMAIL)
      const basePath = instance === "workforce" ? WORKFORCE_BASE_PATH : PORTAL_BASE_PATH
      const auth = instance === "workforce" ? workforce.auth : portal.auth
      const sessionTable = instance === "workforce" ? workforceSessions : portalSessions

      const response = await auth.handler(
        postJson(`${basePath}/update-session`, { authMethod: "passkey" }, signedIn.cookies)
      )
      const body = (await response.json()) as { message?: string }

      expect(response.status).toBe(400)
      expect(body.message).toBe("authMethod is not allowed to be set")
      expect(setsSessionCookie(response)).toBe(false)
      expect(await readStamp(sessionTable, signedIn.cookies)).toBe(stamp)
    }
  )

  test("the re-issued session keeps the password stamp when TOTP enrolment completes", async () => {
    const staff = await signUpWithPassword(workforce.auth, STAFF_EMAIL)

    const enrolment = await enrolTotp(workforce.auth, staff)

    expect(readSessionToken(enrolment.cookies)).not.toBe(readSessionToken(staff.cookies))
    expect(await readStamp(workforceSessions, enrolment.cookies)).toBe("password")
  })

  test("the re-issued session keeps the password_totp stamp when a password change revokes other sessions", async () => {
    const staff = await signUpWithPassword(workforce.auth, STAFF_EMAIL)
    const { secret } = await enrolTotp(workforce.auth, staff)
    const challenge = await startSecondFactorSignIn(workforce.auth, STAFF_EMAIL)
    const cookies = await completeSecondFactor(
      workforce.auth,
      "verify-totp",
      generateTotpCode(secret),
      challenge
    )

    const response = await workforce.auth.handler(
      postJson(
        `${WORKFORCE_BASE_PATH}/change-password`,
        {
          currentPassword: WORKFORCE_PASSWORD,
          newPassword: "Another-Horse-Battery-2",
          revokeOtherSessions: true
        },
        cookies
      )
    )
    const reissued = toCookieHeader(response.headers)

    expect(response.status).toBe(200)
    expect(readSessionToken(reissued)).not.toBe(readSessionToken(cookies))
    expect(await readStamp(workforceSessions, reissued)).toBe("password_totp")
  })

  test("no session is created when a path outside the vocabulary signs the user in", async () => {
    const verifying = buildStampedWorkforceAuth({ autoSignInAfterVerification: true })
    const staff = await signUpWithPassword(verifying.auth, STAFF_EMAIL)
    const link = await requestVerificationLink(verifying.auth, STAFF_EMAIL)
    const sessionsBefore = await database.$count(workforceSessions, sql`"userId" = ${staff.userId}`)

    const response = await verifying.auth.handler(new Request(link))

    expect(response.status).toBe(500)
    expect(setsSessionCookie(response)).toBe(false)
    expect(await database.$count(workforceSessions, sql`"userId" = ${staff.userId}`)).toBe(
      sessionsBefore
    )
  })

  test("no session is created when a signed-in user follows another user's verification link", async () => {
    const verifying = buildStampedWorkforceAuth({ autoSignInAfterVerification: true })
    const staff = await signUpWithPassword(verifying.auth, STAFF_EMAIL)
    const registrant = await signUpWithPassword(verifying.auth, REGISTRANT_EMAIL)
    const link = await requestVerificationLink(verifying.auth, REGISTRANT_EMAIL)
    const sessionsBefore = await database.$count(
      workforceSessions,
      sql`"userId" = ${registrant.userId}`
    )

    const response = await verifying.auth.handler(new Request(link, { headers: staff.cookies }))

    expect(response.status).toBe(500)
    expect(setsSessionCookie(response)).toBe(false)
    expect(await database.$count(workforceSessions, sql`"userId" = ${registrant.userId}`)).toBe(
      sessionsBefore
    )
  })

  test("a refreshed session keeps its stamp when updateAge has passed", async () => {
    const staff = await signUpWithPassword(workforce.auth, STAFF_EMAIL)
    const token = readSessionToken(staff.cookies)
    const [before] = await database.execute<{ expiresAt: string }>(
      sql`SELECT "expiresAt" FROM ${workforceSessions} WHERE token = ${token}`
    )

    // Only `Date` is faked, so the database driver's own timers keep running.
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(Date.now() + (24 * 60 * 60 + 60) * 1000)

    const session = await workforce.auth.api.getSession({
      headers: staff.cookies,
      query: { disableCookieCache: true }
    })
    const [after] = await database.execute<{ expiresAt: string; authMethod: string | null }>(
      sql`SELECT "expiresAt", "authMethod" FROM ${workforceSessions} WHERE token = ${token}`
    )

    expect(Date.parse(after?.expiresAt ?? "")).toBeGreaterThan(Date.parse(before?.expiresAt ?? ""))
    expect(after?.authMethod).toBe("password")
    expect(readAuthMethod(session?.session)).toBe("password")
  })

  test("getSession answers the stamp from the cookie cache when the session row is gone", async () => {
    const staff = await signUpWithPassword(workforce.auth, STAFF_EMAIL)

    await database.execute(sql`DELETE FROM ${workforceSessions} WHERE "userId" = ${staff.userId}`)

    const cached = await workforce.auth.api.getSession({ headers: staff.cookies })
    const stored = await workforce.auth.api.getSession({
      headers: staff.cookies,
      query: { disableCookieCache: true }
    })

    expect(readAuthMethod(cached?.session)).toBe("password")
    expect(stored).toBeNull()
  })
})
