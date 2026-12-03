import { passkey } from "@better-auth/passkey"

import { sql } from "drizzle-orm"
import { type PgTable } from "drizzle-orm/pg-core"

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"

import { database } from "@/tests/integration/database"

import { toCookieHeader } from "./support/cookies"
import {
  buildPortalAuth,
  buildWorkforceAuth,
  PORTAL_BASE_PATH,
  SPIKE_BASE_URL,
  WORKFORCE_BASE_PATH
} from "./support/instances"
import {
  registerPasskey,
  requestAuthenticationOptions,
  requestRegistrationOptions,
  signInWithPasskey
} from "./support/passkeyCeremonies"
import { signInWithPassword, signUpWithPassword } from "./support/passwordSignIn"
import { signInByEmailOtp } from "./support/portalSignIn"
import { type SignedIn } from "./support/requests"
import {
  createSoftwareAuthenticator,
  type SoftwareAuthenticator
} from "./support/softwareAuthenticator"
import { createSpikeSchema, dropSpikeSchema, type SpikeTables } from "./support/spikeSchema"

const RP_ID = "localhost"
const USER_VERIFICATION_REQUIRED = { userVerification: "required" } as const
const instanceKinds = ["workforce", "portal"] as const

type InstanceKind = (typeof instanceKinds)[number]

type PasskeyInstance = {
  basePath: string
  tables: SpikeTables
  sessionTable: PgTable
  passkeyTable: PgTable
  handler: (request: Request) => Promise<Response>
  signIn: (email: string) => Promise<SignedIn>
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
        const { userId } = await signUpWithPassword(auth, email)
        const signIn = await signInWithPassword(auth, email)

        return { userId, cookies: toCookieHeader(signIn.headers) }
      }
    }
  }

  const portal = buildPortalAuth({ plugins })

  return {
    basePath: PORTAL_BASE_PATH,
    tables: portal.tables,
    sessionTable: requireTable(portal.tables, "portal_session"),
    passkeyTable: requireTable(portal.tables, "portal_passkey"),
    handler: portal.auth.handler,
    signIn: (email) => signInByEmailOtp(portal, email)
  }
}

function requireTable(tables: SpikeTables, model: string): PgTable {
  const table = tables[model]

  if (!table) throw new Error(`No spike table for the model ${model}`)

  return table
}

function createAuthenticator(): SoftwareAuthenticator {
  return createSoftwareAuthenticator({ rpID: RP_ID, origin: SPIKE_BASE_URL })
}

function setsSessionCookie(response: Response): boolean {
  return response.headers.getSetCookie().some((cookie) => cookie.includes(".session_token="))
}

async function countRowsOfUser(table: PgTable, userId: string): Promise<number> {
  return database.$count(table, sql`"userId" = ${userId}`)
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

      const registration = await requestRegistrationOptions(instance, signedIn.cookies)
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

      const response = await registerPasskey(
        instance,
        signedIn.cookies,
        createAuthenticator(),
        false
      )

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
      const registration = await registerPasskey(instance, signedIn.cookies, authenticator, true)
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
      const registration = await registerPasskey(instance, signedIn.cookies, authenticator, true)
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

      const registration = await requestRegistrationOptions(instance, signedIn.cookies)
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

      const registration = await registerPasskey(instance, signedIn.cookies, authenticator, false)
      const response = await signInWithPasskey(instance, authenticator, false)

      expect(registration.status).toBe(200)
      expect(await countRowsOfUser(instance.passkeyTable, signedIn.userId)).toBe(1)
      expect(response.status).toBe(200)
      expect(setsSessionCookie(response)).toBe(true)
    }
  )
})
