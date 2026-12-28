import { type GenericEndpointContext } from "better-auth"
import { APIError } from "better-auth/api"

import { database } from "@/database"
import { instance } from "@/database/schema"

// Runs in `databaseHooks.user.create.before`, never `after`: a refusal here aborts the sign-up
// before any `users` row is written, whereas an `after` throw would leave the user behind because
// the drizzle adapter does not wrap the create in a real transaction without `transaction: true`
// (out of scope here). A sign-up is admitted exactly two ways: the first owner, who claims the
// single-row `instance` table, or an invitee whose request proves a pending, unexpired invitation
// to their own address. Everything else is refused.
export async function admitRegistration(
  user: { email: string },
  ctx: GenericEndpointContext | null
): Promise<void> {
  const invitationId = readInvitationId(ctx)

  if (invitationId !== null) {
    await admitInvitation(invitationId, user.email)

    return
  }

  await claimInstance()
}

function readInvitationId(ctx: GenericEndpointContext | null): string | null {
  const body: unknown = ctx?.body

  if (typeof body !== "object" || body === null) return null

  const value = (body as { invitationId?: unknown }).invitationId

  return typeof value === "string" && value.length > 0 ? value : null
}

// The id and the address together are the proof: the id alone cannot be guessed and the address
// alone would let a stranger pre-empt an invitee's account. The invitation is read here and nowhere
// else at sign-up, because no Better Auth route serves it before the user exists. `invitationId`
// stays off the returned user — the `users` table has no such column, so it is never stored.
async function admitInvitation(invitationId: string, email: string): Promise<void> {
  const invitation = await database.query.invitations.findFirst({
    where: (fields, { eq }) => eq(fields.id, invitationId)
  })

  const admitted =
    invitation?.status === "pending" &&
    invitation.expiresAt.getTime() > Date.now() &&
    invitation.email.toLowerCase() === email.toLowerCase()

  if (!admitted) {
    throw new APIError("FORBIDDEN", {
      message: "This invitation is not valid",
      code: "INVITATION_INVALID"
    })
  }
}

// The one-row unique index `uq_instance_singleton` settles two simultaneous first registrations:
// the database refuses the loser's claim here, before its user row is written, so the outcome never
// depends on a read that both racers would pass.
async function claimInstance(): Promise<void> {
  try {
    await database.insert(instance).values({ singleton: true })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error

    throw new APIError("FORBIDDEN", {
      message: "Registration is closed",
      code: "REGISTRATION_CLOSED"
    })
  }
}

// Drizzle wraps the driver error in a `DrizzleQueryError`, so the Postgres SQLSTATE sits on `cause`,
// not on the thrown error itself; `23505` is `unique_violation`.
function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false

  const code = (error as { code?: unknown }).code
  const causeCode = (error as { cause?: { code?: unknown } }).cause?.code

  return code === "23505" || causeCode === "23505"
}
