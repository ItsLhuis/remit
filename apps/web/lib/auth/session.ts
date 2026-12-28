import { headers } from "next/headers"

import { notFound, redirect } from "next/navigation"

import { and, eq } from "drizzle-orm"

import { auth } from "@/lib/auth"

import { database } from "@/database"
import { members } from "@/database/schema"

export type Role = "owner" | "accountant" | "assistant"

type RequestHeaders = Awaited<ReturnType<typeof headers>>

type GetSessionOptions = {
  disableCookieCache?: boolean
}

export async function getSession(requestHeaders?: RequestHeaders, options?: GetSessionOptions) {
  return auth.api.getSession({
    headers: requestHeaders ?? (await headers()),
    ...(options?.disableCookieCache
      ? {
          query: {
            disableCookieCache: true
          }
        }
      : {})
  })
}

export async function requireSession(requestHeaders?: RequestHeaders, options?: GetSessionOptions) {
  const session = await getSession(requestHeaders, options)

  if (!session) redirect("/login")

  return session
}

// Denies with `notFound()` rather than a 403 so an unauthorized role cannot use the response to
// learn that a route exists at all.
export async function requireRole(required: Role | Role[]) {
  const requestHeaders = await headers()
  const session = await requireSession(requestHeaders)
  const requiredRoles = Array.isArray(required) ? required : [required]

  const role = await getCurrentRole({
    headers: requestHeaders,
    userId: session.user.id
  })

  if (!isRole(role) || !requiredRoles.includes(role)) notFound()

  return { session, role }
}

type GetCurrentRoleInput = {
  headers: RequestHeaders
  userId: string
}

// A caller's role is their membership in the single business organization, never the active
// organization the session happens to carry: a caller who made some other organization active must
// not borrow its role here. The active organization is only *selected and activated* so Better Auth
// team calls that default to it keep working; this never creates or repairs a membership, which
// `.agents/rules/auth.md` reserves for Better Auth's organization APIs. A user with no member row in
// the business organization resolves to null, which `requireRole` turns into a 404.
export async function getCurrentRole({
  headers,
  userId
}: GetCurrentRoleInput): Promise<string | null> {
  const organization = await database.query.organizations.findFirst({
    columns: { id: true }
  })

  if (!organization) return null

  const member = await database.query.members.findFirst({
    columns: { role: true },
    where: and(eq(members.userId, userId), eq(members.organizationId, organization.id))
  })

  if (!member) return null

  await activateBusinessOrganization(headers, organization.id)

  return member.role
}

// Only written when the session's active organization is not already the business one — just after
// sign-in, say — so a gated read does not turn into a write on every request. `setActiveOrganization`
// is a server-side `auth.api` call, so it is not subject to the `disabledPaths` closure that shuts
// `/organization/set-active` over HTTP (`.agents/rules/security.md`).
async function activateBusinessOrganization(
  requestHeaders: RequestHeaders,
  organizationId: string
): Promise<void> {
  const session = await getSession(requestHeaders)

  if (session?.session.activeOrganizationId === organizationId) return

  await auth.api.setActiveOrganization({
    headers: requestHeaders,
    body: { organizationId }
  })
}

function isRole(value: string | null | undefined): value is Role {
  return value === "owner" || value === "accountant" || value === "assistant"
}
