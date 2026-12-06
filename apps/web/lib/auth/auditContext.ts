import { type GenericEndpointContext } from "better-auth"

import { eq } from "drizzle-orm"

import { type AuditActor, type AuditSignInMethod, type AuditTarget } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { getIpAddress } from "@/lib/utils"

import { database } from "@/database"
import { members } from "@/database/schema"

export type AuditRequest = {
  ipAddress: string | null
  userAgent: string | null
}

// `sessionId` is the session row's id, never its token, which is a bearer credential.
export type AuditSession = {
  userId: string
  sessionId: string | null
}

// The signed-in caller of a server action as its role gate resolved it: the session row's id and the
// role the gate checked, which is the role the action was allowed under.
export type SessionAuditContext = {
  userId: string
  sessionId: string
  role: string
  ipAddress: string | null
  userAgent: string | null
}

export type SessionAuditEntry = {
  actor: AuditActor
  target: AuditTarget
  ipAddress: string | null
  userAgent: string | null
}

export function toSessionAuditEntry(
  context: SessionAuditContext,
  target: AuditTarget
): SessionAuditEntry {
  return {
    actor: {
      type: "user",
      userId: context.userId,
      sessionId: context.sessionId,
      roles: [context.role],
      authMethod: null
    },
    target,
    ipAddress: context.ipAddress,
    userAgent: context.userAgent
  }
}

// The request metadata of an audit entry written from inside Better Auth's pipeline. The route
// reads the same two values from its own request; here they come from the endpoint context, which
// is what `auth.api.*` callers have.
export function readAuditRequest(ctx: GenericEndpointContext): AuditRequest {
  const headers = ctx.headers ?? ctx.request?.headers

  return {
    ipAddress: headers ? getIpAddress(headers) : null,
    userAgent: headers?.get("user-agent") ?? null
  }
}

// Before a session exists the actor is anonymous and the account it claims is only the target; an
// account that did not resolve leaves no target, so nothing about the claimed identity is recorded.
export function toUserTarget(userId: string | null): AuditTarget | null {
  return userId === null ? null : { type: "user", id: userId }
}

export async function toUserAuditActor(
  session: AuditSession,
  authMethod: AuditSignInMethod | null
): Promise<AuditActor> {
  return {
    type: "user",
    userId: session.userId,
    sessionId: session.sessionId,
    roles: await readRoleKeys(session.userId),
    authMethod
  }
}

// A read-only select of a Better Auth-owned table, which `.agents/rules/auth.md` permits where no
// API covers the case: every Better Auth role lookup takes a session's headers, and a sign-in's own
// hooks run before its session cookie exists. A failed read leaves the roles unknown rather than
// failing the sign-in or losing the entry the auth pipeline writes best-effort.
async function readRoleKeys(userId: string): Promise<string[] | null> {
  try {
    const rows = await database
      .select({ role: members.role })
      .from(members)
      .where(eq(members.userId, userId))

    return rows.map((row) => row.role)
  } catch (error) {
    logger.error(
      { action: "readRoleKeys", userId, err: error },
      "Member roles read failed, auditing the user without them"
    )

    return null
  }
}
