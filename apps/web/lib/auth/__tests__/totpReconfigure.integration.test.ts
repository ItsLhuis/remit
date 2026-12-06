import { NextRequest } from "next/server"

import { randomInt } from "node:crypto"

import { asc, eq, like } from "drizzle-orm"

import { afterAll, describe, expect, test, vi } from "vitest"

import { auth } from "@/lib/auth"

import { getRateLimitConnection } from "@/lib/rateLimit/connection"

import { auditLogs, twoFactors, users, verifications } from "@/database/schema"

import { POST } from "@/app/api/auth/[...all]/route"
import { generateTotpCode } from "@/tests/e2e/support/totp"
import { database } from "@/tests/integration/database"

vi.mock("@/features/email/server", () => ({
  isEmailConfigured: () => true,
  sendTransactionalEmail: vi.fn(async () => null)
}))

const ACCOUNT_EMAIL = "totp-reconfigure@example.test"
const ACCOUNT_PASSWORD = "OriginalPassword123!"

// Six characters that are not digits, so no TOTP code from any step can equal it.
const WRONG_CODE = "abcdef"

type EnrolledAccount = {
  headers: Headers
  secret: string
  backupCodes: string[]
}

afterAll(async () => {
  const connection = await getRateLimitConnection()

  connection.disconnect()
})

function readSecret(totpURI: string): string {
  const secret = new URL(totpURI).searchParams.get("secret")

  if (!secret) throw new Error("The TOTP URI carried no secret parameter")

  return secret
}

function toCookieHeader(headers: Headers): Headers {
  const cookie = headers
    .getSetCookie()
    .map((setCookie) => setCookie.split(";")[0])
    .join("; ")

  return new Headers({ cookie })
}

async function signUpAccount(): Promise<Headers> {
  const signUp = await auth.api.signUpEmail({
    body: { email: ACCOUNT_EMAIL, password: ACCOUNT_PASSWORD, name: "Totp Reconfigure" },
    returnHeaders: true
  })

  return toCookieHeader(signUp.headers)
}

// Every enrolment here is a TOTP one; an OTP response would mean the call itself changed.
async function enableTotp(headers: Headers, password: string) {
  const enrolment = await auth.api.enableTwoFactor({ headers, body: { password } })

  if (enrolment.method !== "totp") throw new Error("Better Auth started an OTP enrolment")

  return enrolment
}

// Better Auth rotates the session when the first factor verifies, so only the cookies of that
// response stay valid; the sign-up cookie is dead after it.
async function enrolAccount(): Promise<EnrolledAccount> {
  const signUpHeaders = await signUpAccount()
  const { totpURI, backupCodes } = await enableTotp(signUpHeaders, ACCOUNT_PASSWORD)
  const secret = readSecret(totpURI)

  const verification = await auth.api.verifyTOTP({
    headers: signUpHeaders,
    body: { code: generateTotpCode(secret) },
    returnHeaders: true
  })

  return { headers: toCookieHeader(verification.headers), secret, backupCodes }
}

// The reconfigure dialog's first step: the new secret exists only on the server until a code from
// it verifies.
async function startReconfigure(account: EnrolledAccount): Promise<string> {
  const { totpURI } = await enableTotp(account.headers, ACCOUNT_PASSWORD)

  return readSecret(totpURI)
}

// The dialog's second step, with a session and no sign-in challenge.
async function submitCode(account: EnrolledAccount, code: string): Promise<boolean> {
  return auth.api
    .verifyTOTP({ headers: account.headers, body: { code } })
    .then(() => true)
    .catch(() => false)
}

// A fresh password sign-in ends at the two-factor challenge; its cookie is what verify-totp and
// verify-backup-code read when there is no session.
async function startSignIn(): Promise<Headers> {
  const signIn = await auth.api.signInEmail({
    body: { email: ACCOUNT_EMAIL, password: ACCOUNT_PASSWORD },
    returnHeaders: true
  })

  return toCookieHeader(signIn.headers)
}

async function signInWithTotp(secret: string): Promise<boolean> {
  const headers = await startSignIn()

  return auth.api
    .verifyTOTP({ headers, body: { code: generateTotpCode(secret) } })
    .then(() => true)
    .catch(() => false)
}

async function signInWithBackupCode(code: string): Promise<boolean> {
  const headers = await startSignIn()

  return auth.api
    .verifyBackupCode({ headers, body: { code } })
    .then(() => true)
    .catch(() => false)
}

// Better Auth limits `/two-factor/*` to 3 requests per 10 seconds per address and path, counted in
// Redis that no test resets, so every request of a test comes from an address nothing else used.
function randomAddress(): string {
  return `198.51.${randomInt(0, 256)}.${randomInt(1, 255)}`
}

function postAuth(
  path: string,
  request: { cookie: string; body: unknown; address: string }
): Promise<Response> {
  return POST(
    new NextRequest(`http://localhost:3000/api/auth/two-factor/${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: request.cookie,
        origin: "http://localhost:3000",
        "x-forwarded-for": request.address
      },
      body: JSON.stringify(request.body)
    })
  )
}

function readCookie(account: EnrolledAccount): string {
  const cookie = account.headers.get("cookie")

  if (!cookie) throw new Error("The enrolled account carries no session cookie")

  return cookie
}

async function readUserId(): Promise<string> {
  const [user] = await database
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, ACCOUNT_EMAIL))

  if (!user) throw new Error("The account under test does not exist")

  return user.id
}

// The plugin keeps the new secret under this identifier until a code from it verifies.
function pendingIdentifier(userId: string): string {
  return `totp-reconfigure-${userId}`
}

async function readPendingEntries(userId: string) {
  return database
    .select()
    .from(verifications)
    .where(eq(verifications.identifier, pendingIdentifier(userId)))
}

async function countFactors(userId: string): Promise<number> {
  const rows = await database.select().from(twoFactors).where(eq(twoFactors.userId, userId))

  return rows.length
}

describe("reconfiguring a verified TOTP factor", () => {
  test("keeps the old authenticator and recovery codes when a reconfigure stops after enable", async () => {
    const account = await enrolAccount()

    const newSecret = await startReconfigure(account)

    expect({
      newSecret: await signInWithTotp(newSecret),
      oldSecret: await signInWithTotp(account.secret),
      oldBackupCode: await signInWithBackupCode(account.backupCodes[0])
    }).toEqual({ newSecret: false, oldSecret: true, oldBackupCode: true })
  })

  test("signs in with the new authenticator and refuses the old one when a code from the new secret verified", async () => {
    const account = await enrolAccount()
    const newSecret = await startReconfigure(account)

    await submitCode(account, generateTotpCode(newSecret))

    expect({
      newSecret: await signInWithTotp(newSecret),
      oldSecret: await signInWithTotp(account.secret)
    }).toEqual({ newSecret: true, oldSecret: false })
  })

  test("verifies the same code again when the swap already happened", async () => {
    const account = await enrolAccount()
    const code = generateTotpCode(await startReconfigure(account))

    await submitCode(account, code)

    expect(await submitCode(account, code)).toBe(true)
  })

  test("keeps the saved recovery codes working until generate-backup-codes replaces them when the new secret verified", async () => {
    const account = await enrolAccount()
    const newSecret = await startReconfigure(account)

    await submitCode(account, generateTotpCode(newSecret))

    const savedCodeWorks = await signInWithBackupCode(account.backupCodes[0])

    await auth.api.generateBackupCodes({
      headers: account.headers,
      body: { password: ACCOUNT_PASSWORD }
    })

    expect({
      savedCodeWorks,
      savedCodeAfterReplacement: await signInWithBackupCode(account.backupCodes[1])
    }).toEqual({ savedCodeWorks: true, savedCodeAfterReplacement: false })
  })

  test("keeps the old factor in force when a wrong code is submitted", async () => {
    const account = await enrolAccount()
    const newSecret = await startReconfigure(account)

    const wrongCodeVerified = await submitCode(account, WRONG_CODE)

    expect({
      wrongCodeVerified,
      newSecret: await signInWithTotp(newSecret),
      oldSecret: await signInWithTotp(account.secret)
    }).toEqual({ wrongCodeVerified: false, newSecret: false, oldSecret: true })
  })

  test("verifies a code from the pending secret when an earlier wrong code was refused", async () => {
    const account = await enrolAccount()
    const newSecret = await startReconfigure(account)

    await submitCode(account, WRONG_CODE)

    expect(await submitCode(account, generateTotpCode(newSecret))).toBe(true)
  })

  test("refuses the request and keeps the old factor when the password is wrong", async () => {
    const account = await enrolAccount()

    const refused = await auth.api
      .enableTwoFactor({ headers: account.headers, body: { password: "WrongPassword123!" } })
      .then(() => false)
      .catch(() => true)

    expect({
      refused,
      oldSecret: await signInWithTotp(account.secret),
      oldBackupCode: await signInWithBackupCode(account.backupCodes[0])
    }).toEqual({ refused: true, oldSecret: true, oldBackupCode: true })
  })

  test("refuses the request and keeps the old factor when the body fails validation", async () => {
    const account = await enrolAccount()

    const response = await postAuth("enable", {
      cookie: readCookie(account),
      body: { password: 123 },
      address: randomAddress()
    })

    expect({
      status: response.status,
      oldSecret: await signInWithTotp(account.secret),
      oldBackupCode: await signInWithBackupCode(account.backupCodes[0])
    }).toEqual({ status: 400, oldSecret: true, oldBackupCode: true })
  })

  test("switches the factor over HTTP only when a code from the new secret verifies", async () => {
    const account = await enrolAccount()
    const cookie = readCookie(account)
    const address = randomAddress()

    const enable = await postAuth("enable", {
      cookie,
      body: { password: ACCOUNT_PASSWORD },
      address
    })
    const enableBody: { totpURI: string; backupCodes: string[] } = await enable.json()
    const newSecret = readSecret(enableBody.totpURI)

    const wrongCode = await postAuth("verify-totp", { cookie, body: { code: WRONG_CODE }, address })
    const oldSecretAfterWrongCode = await signInWithTotp(account.secret)
    const rightCode = await postAuth("verify-totp", {
      cookie,
      body: { code: generateTotpCode(newSecret) },
      address
    })

    expect({
      enable: enable.status,
      backupCodes: enableBody.backupCodes,
      wrongCode: wrongCode.status,
      oldSecretAfterWrongCode,
      rightCode: rightCode.status,
      newSecretAfterRightCode: await signInWithTotp(newSecret)
    }).toEqual({
      enable: 200,
      backupCodes: [],
      wrongCode: 401,
      oldSecretAfterWrongCode: true,
      rightCode: 200,
      newSecretAfterRightCode: true
    })
  })

  test("replaces the pending secret when enable is called twice before a code verifies", async () => {
    const account = await enrolAccount()
    const firstSecret = await startReconfigure(account)
    const secondSecret = await startReconfigure(account)

    expect({
      pendingEntries: (await readPendingEntries(await readUserId())).length,
      firstSecret: await submitCode(account, generateTotpCode(firstSecret)),
      secondSecret: await submitCode(account, generateTotpCode(secondSecret))
    }).toEqual({ pendingEntries: 1, firstSecret: false, secondSecret: true })
  })

  test("deletes the pending entry when a code from the new secret verified", async () => {
    const account = await enrolAccount()
    const newSecret = await startReconfigure(account)

    await submitCode(account, generateTotpCode(newSecret))

    expect((await readPendingEntries(await readUserId())).length).toBe(0)
  })

  test("expires the pending entry with the session that made it", async () => {
    const account = await enrolAccount()

    await startReconfigure(account)

    const session = await auth.api.getSession({ headers: account.headers })
    const [entry] = await readPendingEntries(await readUserId())

    if (!session || !entry) throw new Error("The session or the pending entry is missing")

    expect(entry.expiresAt).toEqual(session.session.expiresAt)
  })

  test("verifies against the factor in force when the pending entry has expired", async () => {
    const account = await enrolAccount()
    const newSecret = await startReconfigure(account)
    const userId = await readUserId()

    await database
      .update(verifications)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(verifications.identifier, pendingIdentifier(userId)))

    expect({
      pendingSecret: await submitCode(account, generateTotpCode(newSecret)),
      oldSecret: await submitCode(account, generateTotpCode(account.secret))
    }).toEqual({ pendingSecret: false, oldSecret: true })
  })

  test("refuses the code through Better Auth when the factor row is gone before the code is submitted", async () => {
    const account = await enrolAccount()
    const newSecret = await startReconfigure(account)

    await database.delete(twoFactors).where(eq(twoFactors.userId, await readUserId()))

    const response = await postAuth("verify-totp", {
      cookie: readCookie(account),
      body: { code: generateTotpCode(newSecret) },
      address: randomAddress()
    })

    expect(response.status).toBe(400)
  })
})

describe("enrolling a first TOTP factor", () => {
  test("hands the second enable of an unverified enrolment to Better Auth and enrols from the new secret", async () => {
    const headers = await signUpAccount()

    await enableTotp(headers, ACCOUNT_PASSWORD)

    const second = await enableTotp(headers, ACCOUNT_PASSWORD)
    const secret = readSecret(second.totpURI)

    await auth.api.verifyTOTP({ headers, body: { code: generateTotpCode(secret) } })

    expect({
      hasBackupCodes: second.backupCodes.length > 0,
      factors: await countFactors(await readUserId()),
      newSecret: await signInWithTotp(secret)
    }).toEqual({ hasBackupCodes: true, factors: 1, newSecret: true })
  })

  test("holds the secret when a factor row has no verified flag, as Better Auth treats it as verified", async () => {
    const account = await enrolAccount()

    await database
      .update(twoFactors)
      .set({ verified: null })
      .where(eq(twoFactors.userId, await readUserId()))

    const { backupCodes } = await enableTotp(account.headers, ACCOUNT_PASSWORD)

    expect({
      backupCodes,
      oldSecret: await signInWithTotp(account.secret)
    }).toEqual({ backupCodes: [], oldSecret: true })
  })

  test("verifies a code from the new secret when a reconfiguration entry outlived the removed factor", async () => {
    const account = await enrolAccount()
    const userId = await readUserId()

    await startReconfigure(account)
    await database.delete(twoFactors).where(eq(twoFactors.userId, userId))
    await database.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, userId))

    // With no factor left, a password sign-in opens a full session, so the cached user data of the
    // old session cannot claim a factor that is gone.
    const reenrolling = { ...account, headers: await startSignIn() }
    const { totpURI } = await enableTotp(reenrolling.headers, ACCOUNT_PASSWORD)
    const secret = readSecret(totpURI)

    expect({
      newSecretVerified: await submitCode(reenrolling, generateTotpCode(secret)),
      newSecretSignsIn: await signInWithTotp(secret)
    }).toEqual({ newSecretVerified: true, newSecretSignsIn: true })
  })
})

type TotpAuditEntry = {
  event: string
  actorType: string | null
  actorId: string | null
  sessionId: string | null
  authMethod: string | null
  targetEntityId: string | null
  ipAddress: string | null
}

// The acting user with the session that made the change; a factor change is not a sign-in, so it
// records no sign-in method.
function totpEntry(event: string, userId: string, ipAddress: string | null): TotpAuditEntry {
  return {
    event,
    actorType: "user",
    actorId: userId,
    sessionId: expect.any(String),
    authMethod: null,
    targetEntityId: userId,
    ipAddress
  }
}

async function readTotpAudit(): Promise<TotpAuditEntry[]> {
  return database
    .select({
      event: auditLogs.event,
      actorType: auditLogs.actorType,
      actorId: auditLogs.actorId,
      sessionId: auditLogs.sessionId,
      authMethod: auditLogs.authMethod,
      targetEntityId: auditLogs.targetEntityId,
      ipAddress: auditLogs.ipAddress
    })
    .from(auditLogs)
    .where(like(auditLogs.event, "auth.totp.%"))
    .orderBy(asc(auditLogs.createdAt))
}

async function readNewTotpAudit(before: TotpAuditEntry[]): Promise<TotpAuditEntry[]> {
  return (await readTotpAudit()).slice(before.length)
}

describe("auditing changes of the TOTP factor", () => {
  test("writes a reconfiguration start and no reconfiguration when a reconfigure stops after enable", async () => {
    const account = await enrolAccount()
    const userId = await readUserId()
    const before = await readTotpAudit()

    await startReconfigure(account)

    expect(await readNewTotpAudit(before)).toEqual([
      totpEntry("auth.totp.reconfigure_started", userId, null)
    ])
  })

  test("writes one reconfiguration with the acting user when the new secret verified", async () => {
    const account = await enrolAccount()
    const userId = await readUserId()
    const code = generateTotpCode(await startReconfigure(account))
    const before = await readTotpAudit()

    await submitCode(account, code)

    expect(await readNewTotpAudit(before)).toEqual([
      totpEntry("auth.totp.reconfigured", userId, null)
    ])
  })

  test("writes no further entry when the swap code is resubmitted and recovery codes are replaced", async () => {
    const account = await enrolAccount()
    const code = generateTotpCode(await startReconfigure(account))

    await submitCode(account, code)

    const before = await readTotpAudit()

    await submitCode(account, code)
    await auth.api.generateBackupCodes({
      headers: account.headers,
      body: { password: ACCOUNT_PASSWORD }
    })

    expect(await readNewTotpAudit(before)).toEqual([])
  })

  test("writes no TOTP entry when a wrong code is submitted during a reconfigure", async () => {
    const account = await enrolAccount()

    await startReconfigure(account)

    const before = await readTotpAudit()

    await submitCode(account, WRONG_CODE)

    expect(await readNewTotpAudit(before)).toEqual([])
  })

  test("writes one reconfiguration with the acting user when a first factor verified", async () => {
    const headers = await signUpAccount()
    const userId = await readUserId()
    const { totpURI } = await enableTotp(headers, ACCOUNT_PASSWORD)

    expect(await readTotpAudit()).toEqual([])

    await auth.api.verifyTOTP({ headers, body: { code: generateTotpCode(readSecret(totpURI)) } })

    expect(await readTotpAudit()).toEqual([totpEntry("auth.totp.reconfigured", userId, null)])
  })

  test("writes no TOTP entry when a second factor completes a sign-in", async () => {
    const account = await enrolAccount()
    const before = await readTotpAudit()

    await signInWithTotp(account.secret)

    expect(await readNewTotpAudit(before)).toEqual([])
  })

  test("writes the request address once when enable is posted through the route", async () => {
    const account = await enrolAccount()
    const userId = await readUserId()
    const address = randomAddress()
    const before = await readTotpAudit()

    await postAuth("enable", {
      cookie: readCookie(account),
      body: { password: ACCOUNT_PASSWORD },
      address
    })

    expect(await readNewTotpAudit(before)).toEqual([
      totpEntry("auth.totp.reconfigure_started", userId, address)
    ])
  })
})
