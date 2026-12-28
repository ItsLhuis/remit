import { randomUUID } from "node:crypto"

import { eq } from "drizzle-orm"

import { afterAll, describe, expect, test } from "vitest"

import { auth } from "@/lib/auth"
import { admitRegistration } from "@/lib/auth/registrationGate"

import { getRateLimitConnection } from "@/lib/rateLimit/connection"

import { instance, users } from "@/database/schema"

import { makeInvitation, makeMember, makeOrganization, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

const PASSWORD = "RegistrationGate123!"

afterAll(async () => {
  const connection = await getRateLimitConnection()

  connection.disconnect()
})

function readApiError(error: unknown): { statusCode: number | null; code: string | null } {
  const record = error as { statusCode?: unknown; body?: { code?: unknown } }

  return {
    statusCode: typeof record?.statusCode === "number" ? record.statusCode : null,
    code: typeof record?.body?.code === "string" ? record.body.code : null
  }
}

async function signUp(email: string, invitationId?: string) {
  return auth.api.signUpEmail({
    body: {
      email,
      password: PASSWORD,
      name: "New User",
      ...(invitationId === undefined ? {} : { invitationId })
    },
    returnHeaders: true
  })
}

async function catchSignUp(email: string, invitationId?: string): Promise<unknown> {
  try {
    await signUp(email, invitationId)

    return null
  } catch (error) {
    return error
  }
}

// A pending, unexpired invitation to `invitee` from an owner of the one organization, with the
// instance already claimed so the bootstrap path is closed and only the invitation can admit.
async function setupInvitation(
  invitee: string,
  overrides?: { status?: string; expiresAt?: Date }
): Promise<void> {
  await database.insert(instance).values({ singleton: true })

  const inviter = await makeUser()
  const organization = await makeOrganization()

  await makeMember({ userId: inviter.id, organizationId: organization.id, role: "owner" })
  await makeInvitation({
    email: invitee,
    organizationId: organization.id,
    inviterId: inviter.id,
    status: overrides?.status ?? "pending",
    expiresAt: overrides?.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000)
  })
}

describe("admitting a first-owner registration", () => {
  test("admits the first user and claims the instance row when the instance is empty", async () => {
    await signUp("first-owner@example.test")

    expect(await database.select().from(users)).toHaveLength(1)
    expect(await database.select().from(instance)).toHaveLength(1)
  })

  test("refuses a second registration and writes no user once the instance is claimed", async () => {
    await signUp("first-owner@example.test")

    const error = await catchSignUp("second@example.test")

    expect(readApiError(error)).toEqual({ statusCode: 403, code: "REGISTRATION_CLOSED" })
    expect(await database.select().from(users)).toHaveLength(1)
  })

  test("leaves exactly one user and one instance row when two first registrations race", async () => {
    const results = await Promise.allSettled([
      signUp("race-a@example.test"),
      signUp("race-b@example.test")
    ])

    const refusals = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => readApiError(result.reason))

    expect(refusals).toEqual([{ statusCode: 403, code: "REGISTRATION_CLOSED" }])
    expect(await database.select().from(users)).toHaveLength(1)
    expect(await database.select().from(instance)).toHaveLength(1)
  })
})

describe("admitting an invited registration", () => {
  test("admits a matching pending invitation without claiming the instance row", async () => {
    await setupInvitation("invitee@example.test")

    const invitation = await database.query.invitations.findFirst()

    if (!invitation) throw new Error("The invitation was not created")

    await signUp("invitee@example.test", invitation.id)

    const invitee = await database
      .select()
      .from(users)
      .where(eq(users.email, "invitee@example.test"))

    expect(invitee).toHaveLength(1)
    expect(await database.select().from(instance)).toHaveLength(1)
  })

  test("never stores invitationId on the created user", async () => {
    await setupInvitation("invitee@example.test")

    const invitation = await database.query.invitations.findFirst()

    if (!invitation) throw new Error("The invitation was not created")

    const result = await signUp("invitee@example.test", invitation.id)

    const [invitee] = await database
      .select()
      .from(users)
      .where(eq(users.email, "invitee@example.test"))

    expect(result.response.user).not.toHaveProperty("invitationId")
    expect(invitee && Object.keys(invitee)).not.toContain("invitationId")
  })

  test("refuses an invitation whose email does not match the sign-up email", async () => {
    await setupInvitation("invitee@example.test")

    const invitation = await database.query.invitations.findFirst()

    if (!invitation) throw new Error("The invitation was not created")

    const error = await catchSignUp("stranger@example.test", invitation.id)

    expect(readApiError(error)).toEqual({ statusCode: 403, code: "INVITATION_INVALID" })
    expect(
      await database.select().from(users).where(eq(users.email, "stranger@example.test"))
    ).toEqual([])
  })

  test("refuses an expired invitation", async () => {
    await setupInvitation("invitee@example.test", { expiresAt: new Date(Date.now() - 60 * 1000) })

    const invitation = await database.query.invitations.findFirst()

    if (!invitation) throw new Error("The invitation was not created")

    const error = await catchSignUp("invitee@example.test", invitation.id)

    expect(readApiError(error)).toEqual({ statusCode: 403, code: "INVITATION_INVALID" })
    expect(
      await database.select().from(users).where(eq(users.email, "invitee@example.test"))
    ).toEqual([])
  })

  test("refuses a cancelled invitation", async () => {
    await setupInvitation("invitee@example.test", { status: "canceled" })

    const invitation = await database.query.invitations.findFirst()

    if (!invitation) throw new Error("The invitation was not created")

    const error = await catchSignUp("invitee@example.test", invitation.id)

    expect(readApiError(error)).toEqual({ statusCode: 403, code: "INVITATION_INVALID" })
    expect(
      await database.select().from(users).where(eq(users.email, "invitee@example.test"))
    ).toEqual([])
  })

  test("refuses an invited email that carries no invitationId once the instance is claimed", async () => {
    await setupInvitation("invitee@example.test")

    const error = await catchSignUp("invitee@example.test")

    expect(readApiError(error)).toEqual({ statusCode: 403, code: "REGISTRATION_CLOSED" })
    expect(
      await database.select().from(users).where(eq(users.email, "invitee@example.test"))
    ).toEqual([])
  })
})

describe("hardening the registration gate", () => {
  test("answers a malformed invitationId with INVITATION_INVALID, not a failed query", async () => {
    await signUp("first-owner@example.test")

    const error = await catchSignUp("invitee@example.test", "not-a-uuid")

    expect(readApiError(error)).toEqual({ statusCode: 403, code: "INVITATION_INVALID" })
    expect(
      await database.select().from(users).where(eq(users.email, "invitee@example.test"))
    ).toEqual([])
  })

  test("stays closed when a user exists but the instance marker row is empty", async () => {
    await makeUser({ email: "owner-without-marker@example.test" })

    // The database hook is the final guard: it refuses directly, before any insert, when the
    // instance is already owned, so a missing marker row cannot reopen registration.
    await expect(admitRegistration({ email: "second@example.test" }, null)).rejects.toMatchObject({
      statusCode: 403,
      body: { code: "REGISTRATION_CLOSED" }
    })
    expect(await database.select().from(instance)).toEqual([])
  })

  test("gives a new and an existing address the same answer on a closed instance", async () => {
    await signUp("first-owner@example.test")

    const existing = await catchSignUp("first-owner@example.test")
    const fresh = await catchSignUp("new@example.test")

    // An existing address must not answer USER_ALREADY_EXISTS: that would reveal the account. Both
    // get the closed-registration answer, before Better Auth ever looks the address up.
    expect(readApiError(existing)).toEqual({ statusCode: 403, code: "REGISTRATION_CLOSED" })
    expect(readApiError(fresh)).toEqual({ statusCode: 403, code: "REGISTRATION_CLOSED" })
  })

  test("gives the same answer for an invalid invitationId whether the address exists or not", async () => {
    await signUp("first-owner@example.test")

    const unknownInvitation = randomUUID()
    const existing = await catchSignUp("first-owner@example.test", unknownInvitation)
    const fresh = await catchSignUp("new@example.test", unknownInvitation)

    expect(readApiError(existing)).toEqual({ statusCode: 403, code: "INVITATION_INVALID" })
    expect(readApiError(fresh)).toEqual({ statusCode: 403, code: "INVITATION_INVALID" })
  })
})
