import { randomBytes } from "node:crypto"

import { passkey } from "@better-auth/passkey"

import { twoFactor } from "better-auth/plugins"

import { sql } from "drizzle-orm"

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"

import { generateTotpCode } from "@/tests/e2e/support/totp"
import { database } from "@/tests/integration/database"

import { toCookieHeader } from "./support/cookies"
import {
  buildPortalAuth,
  buildWorkforceAuth,
  PORTAL_BASE_PATH,
  PORTAL_COOKIE_PREFIX,
  SPIKE_BASE_URL
} from "./support/instances"
import { createSpikeSchema, dropSpikeSchema, type SpikeTables } from "./support/spikeSchema"

const WORKFORCE_BASE_PATH = "/api/auth"
// Better Auth's default cookie prefix, which the workforce instance keeps as production does.
const WORKFORCE_COOKIE_PREFIX = "better-auth"
const PASSWORD = "Correct-Horse-Battery-1"
const SIGN_UP_BODY = { email: "staff@example.test", password: PASSWORD, name: "Staff" }
// The cookie cache the workforce instance runs with, as production does.
const SESSION_COOKIE_CACHE = { enabled: true, maxAge: 5 * 60 }

const secretCases = [
  { label: "distinct secrets", secrets: () => ({}) },
  { label: "one shared secret", secrets: shareOneSecret }
]

type InstanceSecrets = {
  workforce?: string
  portal?: string
}

type InstanceSetup = {
  secrets?: InstanceSecrets
  portalCachesSessions?: boolean
}

type Instances = ReturnType<typeof buildInstances>

type PortalInstance = Instances["portal"]

type SignedIn = {
  userId: string
  cookies: Headers
}

function buildInstances({ secrets = {}, portalCachesSessions = false }: InstanceSetup = {}) {
  return {
    workforce: buildWorkforceAuth({ secret: secrets.workforce }),
    // A contact has no password, so the second factor is enrolled without one.
    portal: buildPortalAuth({
      secret: secrets.portal,
      plugins: [
        twoFactor({ issuer: "Remit", allowPasswordless: true }),
        passkey({ rpID: "localhost", rpName: "Remit", origin: SPIKE_BASE_URL })
      ],
      // `session` replaces the portal's own whole, so it restates the portal's session model name.
      options: portalCachesSessions
        ? { session: { modelName: "portal_session", cookieCache: SESSION_COOKIE_CACHE } }
        : undefined
    })
  }
}

function shareOneSecret(): InstanceSecrets {
  const secret = randomBytes(32).toString("base64url")

  return { workforce: secret, portal: secret }
}

async function signUpWorkforce(
  workforce: Instances["workforce"],
  email: string
): Promise<SignedIn> {
  const { headers, response } = await workforce.auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: "Workforce User" },
    returnHeaders: true
  })

  return { userId: response.user.id, cookies: toCookieHeader(headers) }
}

async function signInByEmailOtp(portal: PortalInstance, email: string): Promise<SignedIn> {
  await portal.auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } })

  const message = portal.outbox.findLast((sent) => sent.email === email)

  if (message?.kind !== "email-otp") throw new Error("The portal sent no sign-in code")

  const { headers, response } = await portal.auth.api.signInEmailOTP({
    body: { email, otp: message.otp },
    returnHeaders: true
  })

  return { userId: response.user.id, cookies: toCookieHeader(headers) }
}

async function signInByMagicLink(portal: PortalInstance, email: string): Promise<Headers> {
  await portal.auth.api.signInMagicLink({ body: { email }, headers: new Headers() })

  const message = portal.outbox.findLast((sent) => sent.email === email)

  if (message?.kind !== "magic-link") throw new Error("The portal sent no magic link")

  const response = await portal.auth.handler(new Request(message.url))

  return toCookieHeader(response.headers)
}

// Each cookie twice: under the name it was issued with, and renamed into the receiving instance's
// prefix, so the receiver actually reads the value instead of ignoring an unknown cookie name.
function presentCookiesAs(cookies: Headers, fromPrefix: string, toPrefix: string): Headers {
  const issued = (cookies.get("cookie") ?? "").split("; ").filter(Boolean)
  const renamed = issued
    .filter((pair) => pair.startsWith(`${fromPrefix}.`))
    .map((pair) => `${toPrefix}.${pair.slice(fromPrefix.length + 1)}`)

  return new Headers({ cookie: [...issued, ...renamed].join("; ") })
}

function cookieNames(cookies: Headers): string[] {
  return (cookies.get("cookie") ?? "")
    .split("; ")
    .filter(Boolean)
    .map((pair) => pair.slice(0, pair.indexOf("=")))
}

async function listTablesWithRows(tables: SpikeTables): Promise<string[]> {
  const counts = await Promise.all(
    Object.entries(tables).map(
      async ([name, table]) => [name, await database.$count(table)] as const
    )
  )

  return counts
    .filter(([, count]) => count > 0)
    .map(([name]) => name)
    .sort()
}

function postJson(path: string, body: Record<string, unknown>): Request {
  return new Request(`${SPIKE_BASE_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: SPIKE_BASE_URL },
    body: JSON.stringify(body)
  })
}

describe("two Better Auth instances in one process", () => {
  const reference = buildInstances()
  const allTables = { ...reference.workforce.tables, ...reference.portal.tables }

  beforeAll(async () => {
    await createSpikeSchema([reference.workforce.tables, reference.portal.tables])
  })

  // `tests/integration/setup.ts` truncates only `public`, so the spike schema is reset here.
  beforeEach(async () => {
    const tableList = sql.join(
      Object.values(allTables).map((table) => sql`${table}`),
      sql.raw(", ")
    )

    await database.execute(sql`TRUNCATE TABLE ${tableList} CASCADE`)
  })

  afterAll(async () => {
    await dropSpikeSchema()
  })

  test("email OTP sign-in writes only portal tables when a contact signs in", async () => {
    const { portal } = buildInstances()

    await signInByEmailOtp(portal, "contact@example.test")

    const written = await listTablesWithRows(allTables)

    expect(written).toEqual(expect.arrayContaining(["portal_session", "portal_user"]))
    expect(written.filter((name) => !name.startsWith("portal_"))).toEqual([])
  })

  test("magic-link sign-in writes only portal tables when a contact follows the link", async () => {
    const { portal } = buildInstances()

    const cookies = await signInByMagicLink(portal, "contact@example.test")

    const written = await listTablesWithRows(allTables)

    expect(await portal.auth.api.getSession({ headers: cookies })).not.toBeNull()
    expect(written).toEqual(expect.arrayContaining(["portal_session", "portal_user"]))
    expect(written.filter((name) => !name.startsWith("portal_"))).toEqual([])
  })

  test("workforce sign-up writes only workforce tables when a user registers with a password", async () => {
    const { workforce } = buildInstances()

    await signUpWorkforce(workforce, "staff@example.test")

    const written = await listTablesWithRows(allTables)

    expect(written).toEqual(expect.arrayContaining(["account", "session", "user"]))
    expect(written.filter((name) => name.startsWith("portal_"))).toEqual([])
  })

  test.each(secretCases)(
    "a portal session cookie resolves to no workforce session when the instances have $label",
    async ({ secrets }) => {
      const { workforce, portal } = buildInstances({ secrets: secrets() })
      const contact = await signInByEmailOtp(portal, "contact@example.test")

      const workforceSession = await workforce.auth.api.getSession({
        headers: presentCookiesAs(contact.cookies, PORTAL_COOKIE_PREFIX, WORKFORCE_COOKIE_PREFIX)
      })

      expect(await portal.auth.api.getSession({ headers: contact.cookies })).not.toBeNull()
      expect(workforceSession).toBeNull()
    }
  )

  test.each(secretCases)(
    "a workforce session cookie resolves to no portal session when the instances have $label",
    async ({ secrets }) => {
      const { workforce, portal } = buildInstances({ secrets: secrets() })
      const staff = await signUpWorkforce(workforce, "staff@example.test")

      const portalSession = await portal.auth.api.getSession({
        headers: presentCookiesAs(staff.cookies, WORKFORCE_COOKIE_PREFIX, PORTAL_COOKIE_PREFIX)
      })

      expect(await workforce.auth.api.getSession({ headers: staff.cookies })).not.toBeNull()
      expect(portalSession).toBeNull()
    }
  )

  // A cached session is trusted on its signature alone, so two instances that share a secret accept
  // each other's: each instance needs its own secret (GAP-102 in `openspec/backlog.md`).
  test("a workforce session crosses into the portal when both instances share a secret and cache sessions in cookies", async () => {
    const { workforce, portal } = buildInstances({
      secrets: shareOneSecret(),
      portalCachesSessions: true
    })
    const staff = await signUpWorkforce(workforce, "staff@example.test")

    const portalSession = await portal.auth.api.getSession({
      headers: presentCookiesAs(staff.cookies, WORKFORCE_COOKIE_PREFIX, PORTAL_COOKIE_PREFIX)
    })

    expect(portalSession?.user.id).toBe(staff.userId)
  })

  test("a portal session crosses into the workforce instance when both instances share a secret and cache sessions in cookies", async () => {
    const { workforce, portal } = buildInstances({
      secrets: shareOneSecret(),
      portalCachesSessions: true
    })
    const contact = await signInByEmailOtp(portal, "contact@example.test")

    const workforceSession = await workforce.auth.api.getSession({
      headers: presentCookiesAs(contact.cookies, PORTAL_COOKIE_PREFIX, WORKFORCE_COOKIE_PREFIX)
    })

    expect(workforceSession?.user.id).toBe(contact.userId)
  })

  test("a workforce session cookie resolves to no portal session when both instances cache sessions in cookies with distinct secrets", async () => {
    const { workforce, portal } = buildInstances({ portalCachesSessions: true })
    const staff = await signUpWorkforce(workforce, "staff@example.test")

    const portalSession = await portal.auth.api.getSession({
      headers: presentCookiesAs(staff.cookies, WORKFORCE_COOKIE_PREFIX, PORTAL_COOKIE_PREFIX)
    })

    expect(await workforce.auth.api.getSession({ headers: staff.cookies })).not.toBeNull()
    expect(portalSession).toBeNull()
  })

  test("a portal session cookie resolves to no workforce session when both instances cache sessions in cookies with distinct secrets", async () => {
    const { workforce, portal } = buildInstances({ portalCachesSessions: true })
    const contact = await signInByEmailOtp(portal, "contact@example.test")

    const workforceSession = await workforce.auth.api.getSession({
      headers: presentCookiesAs(contact.cookies, PORTAL_COOKIE_PREFIX, WORKFORCE_COOKIE_PREFIX)
    })

    expect(await portal.auth.api.getSession({ headers: contact.cookies })).not.toBeNull()
    expect(workforceSession).toBeNull()
  })

  test("one email address is two unrelated users when it signs up on both instances", async () => {
    const { workforce, portal } = buildInstances()
    const email = "both@example.test"

    const staff = await signUpWorkforce(workforce, email)
    const contact = await signInByEmailOtp(portal, email)

    const workforceUsers = await database.execute<{ id: string }>(
      sql`SELECT id FROM ${allTables.user} WHERE email = ${email}`
    )
    const portalUsers = await database.execute<{ id: string }>(
      sql`SELECT id FROM ${allTables.portal_user} WHERE email = ${email}`
    )

    expect(staff.userId).not.toBe(contact.userId)
    expect(workforceUsers.map((row) => row.id)).toEqual([staff.userId])
    expect(portalUsers.map((row) => row.id)).toEqual([contact.userId])
  })

  test("organization endpoints answer 404 when called under the portal base path", async () => {
    const { workforce, portal } = buildInstances()
    const organizationBody = { name: "Studio", slug: "studio" }

    const underPortal = await portal.auth.handler(
      postJson(`${PORTAL_BASE_PATH}/organization/create`, organizationBody)
    )
    const underWorkforce = await workforce.auth.handler(
      postJson(`${WORKFORCE_BASE_PATH}/organization/create`, organizationBody)
    )

    expect(underPortal.status).toBe(404)
    expect(underWorkforce.status).not.toBe(404)
  })

  test("email and password routes answer 404 and write nothing when called under the portal base path", async () => {
    const { portal } = buildInstances()
    // Listed by hand rather than read from the portal's options: this list is the guard.
    const passwordRoutes = [
      "/sign-up/email",
      "/sign-in/email",
      "/request-password-reset",
      "/reset-password",
      "/change-password",
      "/verify-password",
      "/email-otp/request-password-reset",
      "/forget-password/email-otp",
      "/email-otp/reset-password"
    ]

    const statuses = await Promise.all(
      passwordRoutes.map(async (route) => {
        const response = await portal.auth.handler(
          postJson(`${PORTAL_BASE_PATH}${route}`, SIGN_UP_BODY)
        )

        return [route, response.status] as const
      })
    )

    expect(Object.fromEntries(statuses)).toEqual(
      Object.fromEntries(passwordRoutes.map((route) => [route, 404]))
    )
    expect(await listTablesWithRows(allTables)).toEqual([])
  })

  test("portal-only endpoints answer 404 when called under the workforce base path", async () => {
    const { workforce, portal } = buildInstances()
    const otpBody = { email: "contact@example.test", type: "sign-in" }
    const magicLinkBody = { email: "contact@example.test" }

    const underWorkforce = await Promise.all([
      workforce.auth.handler(
        postJson(`${WORKFORCE_BASE_PATH}/email-otp/send-verification-otp`, otpBody)
      ),
      workforce.auth.handler(postJson(`${WORKFORCE_BASE_PATH}/sign-in/magic-link`, magicLinkBody))
    ])
    const underPortal = await Promise.all([
      portal.auth.handler(postJson(`${PORTAL_BASE_PATH}/email-otp/send-verification-otp`, otpBody)),
      portal.auth.handler(postJson(`${PORTAL_BASE_PATH}/sign-in/magic-link`, magicLinkBody))
    ])

    expect(underWorkforce.map((response) => response.status)).toEqual([404, 404])
    expect(underPortal.map((response) => response.status)).not.toContain(404)
  })

  test("session cookies carry the remit_portal prefix only when the portal issues them", async () => {
    const { workforce, portal } = buildInstances()

    const contact = await signInByEmailOtp(portal, "contact@example.test")
    const staff = await signUpWorkforce(workforce, "staff@example.test")

    const portalNames = cookieNames(contact.cookies)
    const workforceNames = cookieNames(staff.cookies)

    expect(portalNames).toContain(`${PORTAL_COOKIE_PREFIX}.session_token`)
    expect(portalNames.every((name) => name.startsWith(`${PORTAL_COOKIE_PREFIX}.`))).toBe(true)
    expect(workforceNames).toContain(`${WORKFORCE_COOKIE_PREFIX}.session_token`)
    expect(workforceNames.some((name) => name.includes(PORTAL_COOKIE_PREFIX))).toBe(false)
  })

  test("TOTP enrolment completes on the portal when the contact has no password", async () => {
    const { portal } = buildInstances()
    const contact = await signInByEmailOtp(portal, "contact@example.test")

    const enrolment = await portal.auth.api.enableTwoFactor({
      headers: contact.cookies,
      body: {}
    })

    if (enrolment.method !== "totp") throw new Error("Better Auth started an OTP enrolment")

    const secret = new URL(enrolment.totpURI).searchParams.get("secret")

    if (!secret) throw new Error("Better Auth returned a TOTP URI with no secret parameter")

    await portal.auth.api.verifyTOTP({
      headers: contact.cookies,
      body: { code: generateTotpCode(secret) }
    })

    const enrolled = await database.execute<{ verified: boolean; two_factor_enabled: boolean }>(
      sql`SELECT f."verified", u."twoFactorEnabled" AS two_factor_enabled
          FROM ${allTables.portal_twoFactor} f JOIN ${allTables.portal_user} u ON u.id = f."userId"`
    )

    expect(enrolled).toEqual([{ verified: true, two_factor_enabled: true }])
    expect(await database.$count(allTables.twoFactor)).toBe(0)
  })
})
