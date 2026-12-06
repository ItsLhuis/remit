import { NextResponse, type NextRequest } from "next/server"

import { toNextJsHandler } from "better-auth/next-js"

import { eq } from "drizzle-orm"

import { t } from "@/lib/i18n/server"

import { auth } from "@/lib/auth"
import { toUserAuditActor, toUserTarget, type AuditSession } from "@/lib/auth/auditContext"

import {
  writeAuditEntryBestEffort,
  writeRateLimitTripAudit,
  type AuditActor,
  type AuditTarget
} from "@/lib/audit"

import { logger } from "@/lib/logger"

import { getIpAddress } from "@/lib/utils"

import { countRateLimitTrip } from "@/lib/rateLimit"

import { database } from "@/database"
import { users } from "@/database/schema"

const handler = toNextJsHandler(auth)

// The audit window of every refusal in this file, never one entry per refused attempt: Better
// Auth's limits get one per address and path, the two-factor disable refusal one per instance.
// Better Auth applies its limits itself, counting them in Redis through `lib/rateLimit`'s
// `toBetterAuthRateLimitStorage`, and tells this route only that it refused, so the length is its
// default window and sign-in's, 15 minutes (`lib/auth/index.ts`).
const AUTH_TRIP_WINDOW_MS = 15 * 60 * 1000

type AuditContext = {
  ipAddress: string | null
  userAgent: string | null
}

type AuditedAuthRoute =
  | "signIn"
  | "signUp"
  | "backupCode"
  | "requestPasswordReset"
  | "changePassword"
  | "enableTwoFactor"
  | "verifyTotp"
  | "generateBackupCodes"

function getAuditedRoute(pathname: string): AuditedAuthRoute | null {
  if (pathname.endsWith("/sign-in/email")) return "signIn"
  if (pathname.endsWith("/sign-up/email")) return "signUp"
  if (pathname.endsWith("/two-factor/verify-backup-code")) return "backupCode"
  if (pathname.endsWith("/request-password-reset")) return "requestPasswordReset"
  if (pathname.endsWith("/change-password")) return "changePassword"
  if (pathname.endsWith("/two-factor/enable")) return "enableTwoFactor"
  if (pathname.endsWith("/two-factor/verify-totp")) return "verifyTotp"
  if (pathname.endsWith("/two-factor/generate-backup-codes")) return "generateBackupCodes"

  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function getProperty(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

function getStringProperty(value: unknown, key: string): string | null {
  const property = getProperty(value, key)

  return typeof property === "string" ? property : null
}

// Clones before consuming. A body stream can be read once, and here the original is still needed
// afterwards: `POST` reads the request body for the claimed email and then hands the same request to
// Better Auth, and reads Better Auth's answer for its user id before returning that response to the
// client. Dropping the `clone()` leaves the real consumer with a drained stream.
async function readJson(message: Request | Response): Promise<unknown> {
  try {
    return await message.clone().json()
  } catch {
    return null
  }
}

async function getAuditSession(request: NextRequest): Promise<AuditSession | null> {
  const session = await auth.api.getSession({ headers: request.headers })

  return session ? { userId: session.user.id, sessionId: session.session.id } : null
}

// What a request that arrived with a session records as its actor and target; a request that
// arrived without one is anonymous, with the account it reached as the target when it is known.
async function toRequestPrincipal(
  session: AuditSession | null,
  claimedUserId: string | null
): Promise<{ actor: AuditActor; target: AuditTarget | null }> {
  if (session) {
    return { actor: await toUserAuditActor(session, null), target: toUserTarget(session.userId) }
  }

  return { actor: { type: "anonymous" }, target: toUserTarget(claimedUserId) }
}

// Better Auth answers a reset request the same whether or not the email has an account, so the
// account is looked up here, only to name the target; an email with no account leaves none.
async function findUserIdByEmail(body: unknown): Promise<string | null> {
  const email = getStringProperty(body, "email")

  if (!email) return null

  const context = await auth.$context
  const found = await context.internalAdapter.findUserByEmail(email)

  return found?.user.id ?? null
}

// Remit-owned recovery flag; Better Auth remains responsible for password and session state.
async function clearMustChangePassword(userId: string): Promise<void> {
  await database.update(users).set({ mustChangePassword: false }).where(eq(users.id, userId))
}

function isSuccess(response: Response): boolean {
  return response.status >= 200 && response.status < 300
}

// Swallowed deliberately: the window has already counted this refusal as its first, so a throw here
// would lose the window's only entry and turn the refusal into a server error.
async function getRefusedSession(request: NextRequest): Promise<AuditSession | null> {
  try {
    return await getAuditSession(request)
  } catch (error) {
    logger.error(
      { action: "api.auth.refuseTwoFactorDisable", err: error },
      "Session read failed, auditing the refusal as anonymous"
    )

    return null
  }
}

// TOTP can never be disabled (`.agents/rules/security.md`), and Better Auth's handler clears the
// factor for any session holding the password, so the refusal comes before it. This path is open
// without a session and ahead of Better Auth's limiter, so the audit is windowed across the instance:
// a row per request would let an anonymous caller flood the insert-only `audit_logs`, and the key
// holds neither the address nor the pathname because the caller chooses both (`X-Forwarded-For`, the
// suffix match). The price is that a flood can hide who else tried; the count still says how many.
// Reading the session only for a written entry keeps a flood at one Redis round trip per request.
async function refuseTwoFactorDisable(request: NextRequest): Promise<Response> {
  const context: AuditContext = {
    ipAddress: getIpAddress(request.headers),
    userAgent: request.headers.get("user-agent") ?? null
  }
  const decision = await countRateLimitTrip("auth:two-factor-disable", AUTH_TRIP_WINDOW_MS)

  if (decision.write) {
    const principal = await toRequestPrincipal(await getRefusedSession(request), null)

    await writeAuditEntryBestEffort("auth.totp.disable_refused", {
      ...context,
      ...principal,
      metadata: { suppressedSincePreviousEntry: decision.suppressedSincePreviousEntry }
    })
  }

  return NextResponse.json({ error: t("errors.forbidden") }, { status: 403 })
}

export const GET = handler.GET

export async function POST(request: NextRequest): Promise<Response> {
  const pathname = new URL(request.url).pathname

  if (pathname.endsWith("/two-factor/disable")) return await refuseTwoFactorDisable(request)

  const auditedRoute = getAuditedRoute(pathname)

  if (!auditedRoute) return handler.POST(request)

  const body = await readJson(request)
  const context: AuditContext = {
    ipAddress: getIpAddress(request.headers),
    userAgent: request.headers.get("user-agent") ?? null
  }
  const session =
    auditedRoute === "backupCode" || auditedRoute === "changePassword"
      ? await getAuditSession(request)
      : null

  const response = await handler.POST(request)

  if (response.status === 429) {
    await writeRateLimitTripAudit(
      { key: `auth:${pathname}:${context.ipAddress ?? "unknown"}`, windowMs: AUTH_TRIP_WINDOW_MS },
      { ...context, metadata: { path: pathname } }
    )

    return response
  }

  // Sign-in and sign-up are in `AuditedAuthRoute` only so a 429 reaches the rate-limit audit above.
  // A sign-in's own entries are written inside Better Auth (`lib/auth/authAudit.ts`) and a
  // successful sign-up writes nothing. Dropping either from `getAuditedRoute` would send it down
  // the unaudited fast path and silently stop auditing its rate-limit trips, which `security.md`
  // requires.
  if (auditedRoute === "signUp" || auditedRoute === "signIn") return response

  if (!isSuccess(response)) return response

  // A recovery code that completes a sign-in arrives with no session; Better Auth's answer names
  // the account it signed in to.
  if (auditedRoute === "backupCode") {
    const answeredUserId = getStringProperty(getProperty(await readJson(response), "user"), "id")

    await writeAuditEntryBestEffort("auth.backup_code.consumed", {
      ...context,
      ...(await toRequestPrincipal(session, answeredUserId))
    })

    return response
  }

  if (auditedRoute === "requestPasswordReset") {
    await writeAuditEntryBestEffort("auth.password_reset.email_requested", {
      ...context,
      actor: { type: "anonymous" },
      target: toUserTarget(await findUserIdByEmail(body))
    })

    return response
  }

  if (auditedRoute === "changePassword") {
    if (session) await clearMustChangePassword(session.userId)

    await writeAuditEntryBestEffort("auth.password.changed", {
      ...context,
      ...(await toRequestPrincipal(session, null))
    })

    return response
  }

  // The three two-factor mutations are in `AuditedAuthRoute` only so a 429 reaches the rate-limit
  // audit above. Their entries are written where the factor changes (`lib/auth/totpReconfigure.ts`),
  // which also covers `auth.api.*` callers; writing one per call here would record `enable` and
  // `generate-backup-codes` as reconfigurations and every sign-in verification with no actor.
  return response
}
