import { type GenericEndpointContext } from "better-auth"
import { APIError, createAuthMiddleware } from "better-auth/api"

import { z } from "zod"

import { database } from "@/database"
import { instance } from "@/database/schema"

const SIGN_UP_PATH = "/sign-up/email"

// Parsed as a uuid, never cast: a malformed invitationId answers INVITATION_INVALID rather than
// throwing a failed uuid query against `invitations`.
const invitationIdSchema = z.uuid()

function registrationClosed(): APIError {
  return new APIError("FORBIDDEN", {
    message: "Registration is closed",
    code: "REGISTRATION_CLOSED"
  })
}

function invitationInvalid(): APIError {
  return new APIError("FORBIDDEN", {
    message: "This invitation is not valid",
    code: "INVITATION_INVALID"
  })
}

type InvitationRequest = { kind: "none" } | { kind: "invalid" } | { kind: "id"; id: string }

// "none" is a bootstrap (first-owner) request, "invalid" a present-but-unusable invitationId, and
// "id" a well-formed one. `invitationId` never reaches the created user: the `users` table has no
// such column, so it is dropped on create.
function readInvitation(ctx: GenericEndpointContext | null): InvitationRequest {
  const body: unknown = ctx?.body
  const value =
    typeof body === "object" && body !== null
      ? (body as { invitationId?: unknown }).invitationId
      : undefined

  if (value === undefined || value === null || value === "") return { kind: "none" }

  const parsed = invitationIdSchema.safeParse(value)

  return parsed.success ? { kind: "id", id: parsed.data } : { kind: "invalid" }
}

function readEmail(ctx: GenericEndpointContext | null): string {
  const body: unknown = ctx?.body
  const value =
    typeof body === "object" && body !== null ? (body as { email?: unknown }).email : undefined

  return typeof value === "string" ? value : ""
}

// The id and the address together are the proof: the id alone cannot be guessed and the address
// alone would let a stranger pre-empt an invitee's account.
async function invitationAdmits(invitationId: string, email: string): Promise<boolean> {
  const invitation = await database.query.invitations.findFirst({
    where: (fields, { eq }) => eq(fields.id, invitationId)
  })

  return (
    invitation?.status === "pending" &&
    invitation.expiresAt.getTime() > Date.now() &&
    invitation.email.toLowerCase() === email.toLowerCase()
  )
}

// True once the instance has any user, even when the single-row `instance` marker is absent — a
// user created before the marker existed still owns the instance, so registration stays closed.
async function instanceIsOwned(): Promise<boolean> {
  const owner = await database.query.users.findFirst({ columns: { id: true } })

  return owner != null
}

// Endpoint middleware on `/sign-up/email`, run before Better Auth looks the address up. Better Auth
// answers an existing address with USER_ALREADY_EXISTS, which reveals the account; refusing a closed
// instance here — before that lookup — makes a new and an existing address, and an invalid
// invitationId, give the same answer. It writes nothing: `admitRegistration` claims the `instance`
// row so the unique index still settles the race, and that database hook is the final guard.
export const refuseClosedRegistration = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== SIGN_UP_PATH) return

  const invitation = readInvitation(ctx)

  if (invitation.kind === "invalid") throw invitationInvalid()

  if (invitation.kind === "id") {
    if (!(await invitationAdmits(invitation.id, readEmail(ctx)))) throw invitationInvalid()

    return
  }

  if (await instanceIsOwned()) throw registrationClosed()
})

// Runs in `databaseHooks.user.create.before`, never `after`: a refusal here aborts the sign-up
// before any `users` row is written, whereas an `after` throw would leave the user behind because
// the drizzle adapter does not wrap the create in a real transaction without `transaction: true`
// (out of scope here). The final guard behind `refuseClosedRegistration`: a sign-up is admitted
// exactly two ways, the first owner who claims the single-row `instance` table, or an invitee whose
// request proves a pending, unexpired invitation to their own address.
export async function admitRegistration(
  user: { email: string },
  ctx: GenericEndpointContext | null
): Promise<void> {
  const invitation = readInvitation(ctx)

  if (invitation.kind === "invalid") throw invitationInvalid()

  if (invitation.kind === "id") {
    if (!(await invitationAdmits(invitation.id, user.email))) throw invitationInvalid()

    return
  }

  await claimInstance()
}

// The one-row unique index `uq_instance_singleton` settles two simultaneous first registrations: the
// database refuses the loser's claim here, before its user row is written, so the outcome never
// depends on a read that both racers would pass. The `instanceIsOwned` guard above it closes the
// sequential case where a user exists but the marker row does not.
async function claimInstance(): Promise<void> {
  if (await instanceIsOwned()) throw registrationClosed()

  try {
    await database.insert(instance).values({ singleton: true })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error

    throw registrationClosed()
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
