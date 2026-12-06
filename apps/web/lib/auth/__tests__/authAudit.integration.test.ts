import { asc, desc, eq, like, or } from "drizzle-orm"

import { afterAll, describe, expect, test, vi } from "vitest"

import { auth } from "@/lib/auth"

import { getRateLimitConnection } from "@/lib/rateLimit/connection"

import { auditLogs, sessions, users } from "@/database/schema"

import { generateTotpCode } from "@/tests/e2e/support/totp"
import { makeMember, makeOrganization } from "@/tests/factories"
import { database } from "@/tests/integration/database"

vi.mock("@/features/email/server", () => ({
  isEmailConfigured: () => true,
  sendTransactionalEmail: vi.fn(async () => null)
}))

const ACCOUNT_EMAIL = "auth-audit@example.test"
const ACCOUNT_PASSWORD = "OriginalPassword123!"
const UNKNOWN_EMAIL = "nobody-here@example.test"

// Six characters that are not digits, so no TOTP code from any step can equal it.
const WRONG_CODE = "abcdef"

type AuthAuditEntry = {
  event: string
  actorType: string | null
  actorId: string | null
  sessionId: string | null
  authMethod: string | null
  actorRoles: string[] | null
  targetEntityType: string | null
  targetEntityId: string | null
  metadata: unknown
}

afterAll(async () => {
  const connection = await getRateLimitConnection()

  connection.disconnect()
})

function toCookieHeader(headers: Headers): Headers {
  const cookie = headers
    .getSetCookie()
    .map((setCookie) => setCookie.split(";")[0])
    .join("; ")

  return new Headers({ cookie })
}

function readSecret(totpURI: string): string {
  const secret = new URL(totpURI).searchParams.get("secret")

  if (!secret) throw new Error("The TOTP URI carried no secret parameter")

  return secret
}

async function readUserId(): Promise<string> {
  const [account] = await database.select({ id: users.id }).from(users)

  if (!account) throw new Error("No account exists")

  return account.id
}

async function readLatestSessionId(userId: string): Promise<string> {
  const [session] = await database
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.userId, userId))
    .orderBy(desc(sessions.createdAt))
    .limit(1)

  if (!session) throw new Error("The account holds no session")

  return session.id
}

async function readAuthAudit(): Promise<AuthAuditEntry[]> {
  return database
    .select({
      event: auditLogs.event,
      actorType: auditLogs.actorType,
      actorId: auditLogs.actorId,
      sessionId: auditLogs.sessionId,
      authMethod: auditLogs.authMethod,
      actorRoles: auditLogs.actorRoles,
      targetEntityType: auditLogs.targetEntityType,
      targetEntityId: auditLogs.targetEntityId,
      metadata: auditLogs.metadata
    })
    .from(auditLogs)
    .where(or(like(auditLogs.event, "auth.login.%"), like(auditLogs.event, "auth.backup_codes.%")))
    .orderBy(asc(auditLogs.createdAt))
}

// Every column of every row, so an email in any of them fails the test that wrote it.
async function readEveryAuditColumn(): Promise<string> {
  return JSON.stringify(await database.select().from(auditLogs))
}

function userEntry(
  event: string,
  userId: string,
  sessionId: string,
  authMethod: string | null
): AuthAuditEntry {
  return {
    event,
    actorType: "user",
    actorId: userId,
    sessionId,
    authMethod,
    actorRoles: [],
    targetEntityType: "user",
    targetEntityId: userId,
    metadata: null
  }
}

function anonymousEntry(
  event: string,
  targetUserId: string | null,
  metadata: unknown
): AuthAuditEntry {
  return {
    event,
    actorType: "anonymous",
    actorId: null,
    sessionId: null,
    authMethod: null,
    actorRoles: null,
    targetEntityType: targetUserId === null ? null : "user",
    targetEntityId: targetUserId,
    metadata
  }
}

async function readNewAuthAudit(before: AuthAuditEntry[]): Promise<AuthAuditEntry[]> {
  return (await readAuthAudit()).slice(before.length)
}

async function signUpAccount(): Promise<Headers> {
  const signUp = await auth.api.signUpEmail({
    body: { email: ACCOUNT_EMAIL, password: ACCOUNT_PASSWORD, name: "Auth Audit" },
    returnHeaders: true
  })

  return toCookieHeader(signUp.headers)
}

// Better Auth rotates the session when the first factor verifies, so only the cookies of that
// response stay valid; the sign-up cookie is dead after it.
async function enrolAccount(): Promise<{
  headers: Headers
  secret: string
  backupCodes: string[]
}> {
  const signUpHeaders = await signUpAccount()
  const enrolment = await auth.api.enableTwoFactor({
    headers: signUpHeaders,
    body: { password: ACCOUNT_PASSWORD }
  })

  if (enrolment.method !== "totp") throw new Error("Better Auth started an OTP enrolment")

  const { totpURI, backupCodes } = enrolment
  const secret = readSecret(totpURI)

  const verification = await auth.api.verifyTOTP({
    headers: signUpHeaders,
    body: { code: generateTotpCode(secret) },
    returnHeaders: true
  })

  return { headers: toCookieHeader(verification.headers), secret, backupCodes }
}

// A fresh password sign-in of an enrolled account ends at the two-factor challenge; its cookie is
// what verify-totp and verify-backup-code read when there is no session.
async function startSignIn(): Promise<Headers> {
  const signIn = await auth.api.signInEmail({
    body: { email: ACCOUNT_EMAIL, password: ACCOUNT_PASSWORD },
    returnHeaders: true
  })

  return toCookieHeader(signIn.headers)
}

describe("auditing a sign-in by stage", () => {
  test("writes the password step and the session as the signed-in user when no second factor applies", async () => {
    await signUpAccount()

    const userId = await readUserId()

    await auth.api.signInEmail({ body: { email: ACCOUNT_EMAIL, password: ACCOUNT_PASSWORD } })

    const sessionId = await readLatestSessionId(userId)

    expect(await readAuthAudit()).toEqual([
      userEntry("auth.login.password_verified", userId, sessionId, "password"),
      userEntry("auth.login.succeeded", userId, sessionId, "password")
    ])
  })

  test("records the role keys the signed-in user holds", async () => {
    await signUpAccount()

    const userId = await readUserId()
    const organization = await makeOrganization()

    await makeMember({ userId, organizationId: organization.id, role: "owner" })
    await auth.api.signInEmail({ body: { email: ACCOUNT_EMAIL, password: ACCOUNT_PASSWORD } })

    const entries = await readAuthAudit()

    expect(entries.map((entry) => entry.actorRoles)).toEqual([["owner"], ["owner"]])
  })

  test("writes only the password step, as anonymous with the account as target, when a second factor is still pending", async () => {
    await enrolAccount()

    const userId = await readUserId()
    const before = await readAuthAudit()

    await startSignIn()

    expect(await readNewAuthAudit(before)).toEqual([
      anonymousEntry("auth.login.password_verified", userId, null)
    ])
  })

  test("writes a password failure as anonymous with the account as target and no email", async () => {
    await signUpAccount()

    const userId = await readUserId()
    const before = await readAuthAudit()

    await auth.api
      .signInEmail({ body: { email: ACCOUNT_EMAIL, password: "WrongPassword123!" } })
      .catch(() => null)

    expect(await readNewAuthAudit(before)).toEqual([
      anonymousEntry("auth.login.failed", userId, { stage: "password" })
    ])
    expect(await readEveryAuditColumn()).not.toContain(ACCOUNT_EMAIL)
  })

  test("writes a password failure with no target and nothing about the email when it has no account", async () => {
    await signUpAccount()

    const before = await readAuthAudit()

    await auth.api
      .signInEmail({ body: { email: UNKNOWN_EMAIL, password: "WrongPassword123!" } })
      .catch(() => null)

    expect(await readNewAuthAudit(before)).toEqual([
      anonymousEntry("auth.login.failed", null, { stage: "password" })
    ])
    expect(await readEveryAuditColumn()).not.toContain(UNKNOWN_EMAIL)
  })

  test("writes the session as the user, by TOTP, when a TOTP code completes the sign-in", async () => {
    const account = await enrolAccount()
    const userId = await readUserId()
    const headers = await startSignIn()
    const before = await readAuthAudit()

    await auth.api.verifyTOTP({ headers, body: { code: generateTotpCode(account.secret) } })

    expect(await readNewAuthAudit(before)).toEqual([
      userEntry("auth.login.succeeded", userId, await readLatestSessionId(userId), "password_totp")
    ])
  })

  test("writes the session as the user, by recovery code, when a recovery code completes the sign-in", async () => {
    const account = await enrolAccount()
    const userId = await readUserId()
    const headers = await startSignIn()
    const before = await readAuthAudit()

    await auth.api.verifyBackupCode({ headers, body: { code: account.backupCodes[0] } })

    expect(await readNewAuthAudit(before)).toEqual([
      userEntry(
        "auth.login.succeeded",
        userId,
        await readLatestSessionId(userId),
        "password_backup_code"
      )
    ])
  })

  test("writes a second-factor failure as anonymous with the account as target when the TOTP code is wrong", async () => {
    await enrolAccount()

    const userId = await readUserId()
    const headers = await startSignIn()
    const before = await readAuthAudit()

    await auth.api.verifyTOTP({ headers, body: { code: WRONG_CODE } }).catch(() => null)

    expect(await readNewAuthAudit(before)).toEqual([
      anonymousEntry("auth.login.failed", userId, { stage: "second_factor" })
    ])
  })

  test("writes a second-factor failure when the recovery code is wrong", async () => {
    await enrolAccount()

    const userId = await readUserId()
    const headers = await startSignIn()
    const before = await readAuthAudit()

    await auth.api.verifyBackupCode({ headers, body: { code: "wrong-code" } }).catch(() => null)

    expect(await readNewAuthAudit(before)).toEqual([
      anonymousEntry("auth.login.failed", userId, { stage: "second_factor" })
    ])
  })

  test("writes no login entry when a signed-in user verifies a code outside a sign-in", async () => {
    const account = await enrolAccount()
    const before = await readAuthAudit()

    await auth.api
      .verifyTOTP({ headers: account.headers, body: { code: WRONG_CODE } })
      .catch(() => null)
    await auth.api.verifyTOTP({
      headers: account.headers,
      body: { code: generateTotpCode(account.secret) }
    })

    expect(await readNewAuthAudit(before)).toEqual([])
  })

  test("writes nothing when a second factor is submitted with neither a session nor a challenge", async () => {
    await enrolAccount()

    const before = await readAuthAudit()

    await auth.api.verifyTOTP({ body: { code: WRONG_CODE } }).catch(() => null)
    await auth.api.verifyBackupCode({ body: { code: "wrong-code" } }).catch(() => null)

    expect(await readNewAuthAudit(before)).toEqual([])
  })

  test("writes no login entry when the first factor of an enrolment verifies", async () => {
    await enrolAccount()

    expect(await readAuthAudit()).toEqual([])
  })
})

describe("auditing a recovery code regeneration", () => {
  test("writes the regeneration as the session's user, with no sign-in method", async () => {
    const account = await enrolAccount()
    const userId = await readUserId()
    const sessionId = await readLatestSessionId(userId)
    const before = await readAuthAudit()

    await auth.api.generateBackupCodes({
      headers: account.headers,
      body: { password: ACCOUNT_PASSWORD }
    })

    expect(await readNewAuthAudit(before)).toEqual([
      userEntry("auth.backup_codes.regenerated", userId, sessionId, null)
    ])
  })

  test("writes nothing when the password is wrong and the codes stay", async () => {
    const account = await enrolAccount()
    const before = await readAuthAudit()

    await auth.api
      .generateBackupCodes({ headers: account.headers, body: { password: "WrongPassword123!" } })
      .catch(() => null)

    expect(await readNewAuthAudit(before)).toEqual([])
  })
})
