import { passkey } from "@better-auth/passkey"

import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON
} from "@simplewebauthn/server"

import { sql } from "drizzle-orm"
import { type PgTable } from "drizzle-orm/pg-core"

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"

import { database } from "@/tests/integration/database"

import { toCookieHeader } from "./support/cookies"
import {
  buildPortalAuth,
  buildWorkforceAuth,
  PORTAL_BASE_PATH,
  SPIKE_BASE_URL
} from "./support/instances"
import {
  createSoftwareAuthenticator,
  type SoftwareAuthenticator
} from "./support/softwareAuthenticator"
import { createSpikeSchema, dropSpikeSchema, type SpikeTables } from "./support/spikeSchema"

const WORKFORCE_BASE_PATH = "/api/auth"
const RP_ID = "localhost"
const PASSWORD = "Correct-Horse-Battery-1"
const USER_VERIFICATION_REQUIRED = { userVerification: "required" } as const
const instanceKinds = ["workforce", "portal"] as const

type InstanceKind = (typeof instanceKinds)[number]

type SignedIn = {
  userId: string
  cookies: Headers
}

type PasskeyInstance = {
  basePath: string
  tables: SpikeTables
  sessionTable: PgTable
  passkeyTable: PgTable
  handler: (request: Request) => Promise<Response>
  signIn: (email: string) => Promise<SignedIn>
}

type Ceremony<Options> = {
  options: Options
  cookies: Headers
}

function buildPasskeyInstance(
  kind: InstanceKind,
  authenticatorSelection?: typeof USER_VERIFICATION_REQUIRED
): PasskeyInstance {
  const plugins = [
    passkey({ rpID: RP_ID, rpName: "Remit", origin: SPIKE_BASE_URL, authenticatorSelection })
  ]

  if (kind === "workforce") {
    const { auth, tables } = buildWorkforceAuth({ plugins })

    return {
      basePath: WORKFORCE_BASE_PATH,
      tables,
      sessionTable: requireTable(tables, "session"),
      passkeyTable: requireTable(tables, "passkey"),
      handler: auth.handler,
      signIn: async (email) => {
        const { user } = await auth.api.signUpEmail({
          body: { email, password: PASSWORD, name: "Workforce User" }
        })
        const { headers } = await auth.api.signInEmail({
          body: { email, password: PASSWORD },
          returnHeaders: true
        })

        return { userId: user.id, cookies: toCookieHeader(headers) }
      }
    }
  }

  const { auth, tables, outbox } = buildPortalAuth({ plugins })

  return {
    basePath: PORTAL_BASE_PATH,
    tables,
    sessionTable: requireTable(tables, "portal_session"),
    passkeyTable: requireTable(tables, "portal_passkey"),
    handler: auth.handler,
    signIn: async (email) => {
      await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } })

      const message = outbox.findLast((sent) => sent.email === email)

      if (message?.kind !== "email-otp") throw new Error("The portal sent no sign-in code")

      const { headers, response } = await auth.api.signInEmailOTP({
        body: { email, otp: message.otp },
        returnHeaders: true
      })

      return { userId: response.user.id, cookies: toCookieHeader(headers) }
    }
  }
}

function requireTable(tables: SpikeTables, model: string): PgTable {
  const table = tables[model]

  if (!table) throw new Error(`No spike table for the model ${model}`)

  return table
}

async function requestRegistrationOptions(
  instance: PasskeyInstance,
  signedIn: SignedIn
): Promise<Ceremony<PublicKeyCredentialCreationOptionsJSON>> {
  const response = await instance.handler(
    getRequest(`${instance.basePath}/passkey/generate-register-options`, signedIn.cookies)
  )

  return {
    options: (await response.json()) as PublicKeyCredentialCreationOptionsJSON,
    cookies: withResponseCookies(signedIn.cookies, response.headers)
  }
}

async function verifyRegistration(
  instance: PasskeyInstance,
  cookies: Headers,
  credential: RegistrationResponseJSON
): Promise<Response> {
  return instance.handler(
    postJson(`${instance.basePath}/passkey/verify-registration`, { response: credential }, cookies)
  )
}

async function registerPasskey(
  instance: PasskeyInstance,
  signedIn: SignedIn,
  authenticator: SoftwareAuthenticator,
  userVerified: boolean
): Promise<Response> {
  const { options, cookies } = await requestRegistrationOptions(instance, signedIn)

  return verifyRegistration(instance, cookies, authenticator.register(options, { userVerified }))
}

// A sign-in starts from a browser with no session, so the only cookie is the challenge cookie.
async function requestAuthenticationOptions(
  instance: PasskeyInstance
): Promise<Ceremony<PublicKeyCredentialRequestOptionsJSON>> {
  const response = await instance.handler(
    getRequest(`${instance.basePath}/passkey/generate-authenticate-options`, new Headers())
  )

  return {
    options: (await response.json()) as PublicKeyCredentialRequestOptionsJSON,
    cookies: toCookieHeader(response.headers)
  }
}

async function signInWithPasskey(
  instance: PasskeyInstance,
  authenticator: SoftwareAuthenticator,
  userVerified: boolean
): Promise<Response> {
  const { options, cookies } = await requestAuthenticationOptions(instance)
  const assertion = authenticator.authenticate(options, { userVerified })

  return instance.handler(
    postJson(`${instance.basePath}/passkey/verify-authentication`, { response: assertion }, cookies)
  )
}

function createAuthenticator(): SoftwareAuthenticator {
  return createSoftwareAuthenticator({ rpID: RP_ID, origin: SPIKE_BASE_URL })
}

// Later cookies replace earlier ones of the same name, as a browser's cookie jar does.
function withResponseCookies(cookies: Headers, responseHeaders: Headers): Headers {
  const jar = new Map<string, string>()

  for (const header of [cookies, toCookieHeader(responseHeaders)]) {
    for (const pair of (header.get("cookie") ?? "").split("; ").filter(Boolean)) {
      jar.set(pair.slice(0, pair.indexOf("=")), pair)
    }
  }

  return new Headers({ cookie: [...jar.values()].join("; ") })
}

function setsSessionCookie(response: Response): boolean {
  return response.headers.getSetCookie().some((cookie) => cookie.includes(".session_token="))
}

async function countRowsOfUser(table: PgTable, userId: string): Promise<number> {
  return database.$count(table, sql`"userId" = ${userId}`)
}

function getRequest(path: string, cookies: Headers): Request {
  return new Request(`${SPIKE_BASE_URL}${path}`, { headers: cookies })
}

function postJson(path: string, body: Record<string, unknown>, cookies: Headers): Request {
  const headers = new Headers(cookies)

  headers.set("content-type", "application/json")
  headers.set("origin", SPIKE_BASE_URL)

  return new Request(`${SPIKE_BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  })
}

describe("passkeys with user verification on both Better Auth instances", () => {
  const tableSets = instanceKinds.map((kind) => buildPasskeyInstance(kind).tables)
  const allTables: SpikeTables = Object.fromEntries(
    tableSets.flatMap((tables) => Object.entries(tables))
  )

  beforeAll(async () => {
    await createSpikeSchema(tableSets)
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

  test.each(instanceKinds)(
    "registration and authentication options require user verification on the %s instance when it is required",
    async (kind) => {
      const instance = buildPasskeyInstance(kind, USER_VERIFICATION_REQUIRED)
      const signedIn = await instance.signIn(`${kind}@example.test`)

      const registration = await requestRegistrationOptions(instance, signedIn)
      const authentication = await requestAuthenticationOptions(instance)

      expect(registration.options.authenticatorSelection?.userVerification).toBe("required")
      expect(authentication.options.userVerification).toBe("required")
    }
  )

  test.each(instanceKinds)(
    "a registration without user verification is refused on the %s instance when it is required",
    async (kind) => {
      const instance = buildPasskeyInstance(kind, USER_VERIFICATION_REQUIRED)
      const signedIn = await instance.signIn(`${kind}@example.test`)

      const response = await registerPasskey(instance, signedIn, createAuthenticator(), false)

      expect(response.status).toBe(400)
      expect(await countRowsOfUser(instance.passkeyTable, signedIn.userId)).toBe(0)
    }
  )

  test.each(instanceKinds)(
    "an assertion without user verification is refused and creates no session on the %s instance when it is required",
    async (kind) => {
      const instance = buildPasskeyInstance(kind, USER_VERIFICATION_REQUIRED)
      const authenticator = createAuthenticator()
      const signedIn = await instance.signIn(`${kind}@example.test`)
      const registration = await registerPasskey(instance, signedIn, authenticator, true)
      const sessionsBefore = await countRowsOfUser(instance.sessionTable, signedIn.userId)

      const response = await signInWithPasskey(instance, authenticator, false)

      expect(registration.status).toBe(200)
      expect(response.status).toBe(400)
      expect(setsSessionCookie(response)).toBe(false)
      expect(await countRowsOfUser(instance.sessionTable, signedIn.userId)).toBe(sessionsBefore)
    }
  )

  test.each(instanceKinds)(
    "an assertion with user verification signs in on the %s instance when it is required",
    async (kind) => {
      const instance = buildPasskeyInstance(kind, USER_VERIFICATION_REQUIRED)
      const authenticator = createAuthenticator()
      const signedIn = await instance.signIn(`${kind}@example.test`)
      const registration = await registerPasskey(instance, signedIn, authenticator, true)
      const sessionsBefore = await countRowsOfUser(instance.sessionTable, signedIn.userId)

      const response = await signInWithPasskey(instance, authenticator, true)
      const body = (await response.json()) as { user: { id: string } }

      expect(registration.status).toBe(200)
      expect(response.status).toBe(200)
      expect(body.user.id).toBe(signedIn.userId)
      expect(setsSessionCookie(response)).toBe(true)
      expect(await countRowsOfUser(instance.sessionTable, signedIn.userId)).toBe(sessionsBefore + 1)
    }
  )

  test.each(instanceKinds)(
    "options only prefer user verification on the %s instance when it is left at the default",
    async (kind) => {
      const instance = buildPasskeyInstance(kind)
      const signedIn = await instance.signIn(`${kind}@example.test`)

      const registration = await requestRegistrationOptions(instance, signedIn)
      const authentication = await requestAuthenticationOptions(instance)

      expect(registration.options.authenticatorSelection?.userVerification).toBe("preferred")
      expect(authentication.options.userVerification).toBe("preferred")
    }
  )

  test.each(instanceKinds)(
    "a passkey without user verification registers and signs in on the %s instance when it is left at the default",
    async (kind) => {
      const instance = buildPasskeyInstance(kind)
      const authenticator = createAuthenticator()
      const signedIn = await instance.signIn(`${kind}@example.test`)

      const registration = await registerPasskey(instance, signedIn, authenticator, false)
      const response = await signInWithPasskey(instance, authenticator, false)

      expect(registration.status).toBe(200)
      expect(await countRowsOfUser(instance.passkeyTable, signedIn.userId)).toBe(1)
      expect(response.status).toBe(200)
      expect(setsSessionCookie(response)).toBe(true)
    }
  )
})
