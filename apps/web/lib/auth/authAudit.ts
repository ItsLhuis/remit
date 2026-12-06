import { type BetterAuthPlugin, type GenericEndpointContext } from "better-auth"
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api"

import { z } from "zod"

import { writeAuditEntryBestEffort } from "@/lib/audit"

import { readAuditRequest, toUserAuditActor, toUserTarget } from "./auditContext"

const SIGN_IN_PATH = "/sign-in/email"
const VERIFY_TOTP_PATH = "/two-factor/verify-totp"
const VERIFY_BACKUP_CODE_PATH = "/two-factor/verify-backup-code"
const GENERATE_BACKUP_CODES_PATH = "/two-factor/generate-backup-codes"

// Better Auth's own name for the cookie that carries a sign-in's pending second factor; its
// constant is not exported.
const CHALLENGE_COOKIE_NAME = "two_factor"

// Where the `before` hook leaves the challenge for the `after` hook. Better Auth merges a
// `{ context }` return into the request, and consumes the challenge entry while it verifies, so
// the user is only readable before the endpoint runs.
const CHALLENGE_KEY = "remitSignInChallenge"

const emailBodySchema = z.object({ email: z.string() })

const challengeSchema = z.object({ userId: z.string() })

// What an `after` hook's middleware receives: the endpoint context plus the endpoint's result,
// which Better Auth adds only to the middleware's own context type.
type AfterHookContext = GenericEndpointContext & { context: { returned?: unknown } }

function isSecondFactorPath(path: string | undefined): boolean {
  return path === VERIFY_TOTP_PATH || path === VERIFY_BACKUP_CODE_PATH
}

function readChallengeUserId(ctx: unknown): string | null {
  if (typeof ctx !== "object" || ctx === null || !(CHALLENGE_KEY in ctx)) return null

  const parsed = challengeSchema.safeParse(ctx[CHALLENGE_KEY])

  return parsed.success ? parsed.data.userId : null
}

async function findChallengeUserId(ctx: GenericEndpointContext): Promise<string | null> {
  const cookie = ctx.context.createAuthCookie(CHALLENGE_COOKIE_NAME)
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret)

  if (!identifier) return null

  const entry = await ctx.context.internalAdapter.findVerificationValue(identifier)

  return entry?.value ?? null
}

// A sign-in has no session until it is complete, so the password stage is written by an anonymous
// actor with the claimed account as its target. The account is looked up only to name the target:
// an email with no account leaves none (`openspec/specs/authentication-audit/spec.md`).
async function auditSignIn(ctx: AfterHookContext): Promise<void> {
  const request = readAuditRequest(ctx)

  // Better Auth's two-factor plugin deletes the session a pending sign-in created and clears
  // `newSession` before this hook runs, so a session here is an established one.
  const session = ctx.context.newSession

  if (session && !isAPIError(ctx.context.returned)) {
    const actor = await toUserAuditActor(
      { userId: session.user.id, sessionId: session.session.id },
      "password"
    )
    const target = toUserTarget(session.user.id)

    await writeAuditEntryBestEffort("auth.login.password_verified", { ...request, actor, target })
    await writeAuditEntryBestEffort("auth.login.succeeded", { ...request, actor, target })

    return
  }

  const target = toUserTarget(await findClaimedUserId(ctx))

  if (isAPIError(ctx.context.returned)) {
    await writeAuditEntryBestEffort("auth.login.failed", {
      ...request,
      actor: { type: "anonymous" },
      target,
      metadata: { stage: "password" }
    })

    return
  }

  await writeAuditEntryBestEffort("auth.login.password_verified", {
    ...request,
    actor: { type: "anonymous" },
    target
  })
}

async function auditSecondFactor(ctx: AfterHookContext): Promise<void> {
  // A request that carries a session (the reconfigure dialog, a first enrolment) never has a
  // challenge, so it is not a sign-in; a request with neither is not audited at all, so an
  // anonymous caller cannot add a row per request to the insert-only table.
  const userId = readChallengeUserId(ctx)

  if (!userId) return

  const request = readAuditRequest(ctx)

  if (isAPIError(ctx.context.returned)) {
    await writeAuditEntryBestEffort("auth.login.failed", {
      ...request,
      actor: { type: "anonymous" },
      target: toUserTarget(userId),
      metadata: { stage: "second_factor" }
    })

    return
  }

  // `disableSession` answers with a token and sets no session, so it establishes no login.
  if (
    ctx.path === VERIFY_BACKUP_CODE_PATH &&
    z.object({ disableSession: z.literal(true) }).safeParse(ctx.body).success
  ) {
    return
  }

  const session = ctx.context.newSession

  if (!session) return

  await writeAuditEntryBestEffort("auth.login.succeeded", {
    ...request,
    actor: await toUserAuditActor(
      { userId: session.user.id, sessionId: session.session.id },
      ctx.path === VERIFY_BACKUP_CODE_PATH ? "password_backup_code" : "password_totp"
    ),
    target: toUserTarget(session.user.id)
  })
}

async function auditBackupCodesRegenerated(ctx: AfterHookContext): Promise<void> {
  if (isAPIError(ctx.context.returned)) return

  const session = await getSessionFromCtx(ctx)

  if (!session) return

  await writeAuditEntryBestEffort("auth.backup_codes.regenerated", {
    ...readAuditRequest(ctx),
    actor: await toUserAuditActor({ userId: session.user.id, sessionId: session.session.id }, null),
    target: toUserTarget(session.user.id)
  })
}

async function findClaimedUserId(ctx: GenericEndpointContext): Promise<string | null> {
  const body = emailBodySchema.safeParse(ctx.body)

  if (!body.success) return null

  const found = await ctx.context.internalAdapter.findUserByEmail(body.data.email)

  return found?.user.id ?? null
}

// The sign-in and recovery-code entries are written here and not by the route so that
// `auth.api.*` callers are audited too, and so that `auth.login.succeeded` follows the session
// being established rather than the password step answering.
export const authAudit = {
  id: "auth-audit",
  hooks: {
    before: [
      {
        matcher: (context) => isSecondFactorPath(context.path),
        handler: createAuthMiddleware(async (ctx) => {
          if (await getSessionFromCtx(ctx)) return

          const userId = await findChallengeUserId(ctx)

          if (!userId) return

          return { context: { [CHALLENGE_KEY]: { userId } } }
        })
      }
    ],
    after: [
      {
        matcher: (context) => context.path === SIGN_IN_PATH,
        handler: createAuthMiddleware(auditSignIn)
      },
      {
        matcher: (context) => isSecondFactorPath(context.path),
        handler: createAuthMiddleware(auditSecondFactor)
      },
      {
        matcher: (context) => context.path === GENERATE_BACKUP_CODES_PATH,
        handler: createAuthMiddleware(auditBackupCodesRegenerated)
      }
    ]
  }
} satisfies BetterAuthPlugin
