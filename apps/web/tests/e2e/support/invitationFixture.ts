import { eq } from "drizzle-orm"

import { loadAppContext } from "./appContext"

export type SeededInvitation = { invitationId: string; email: string }

// Seeds a pending invitation from the instance owner's organization — the row the owner would create
// in team settings — so the invitee e2e exercises the invited sign-up path without driving the team
// UI. It uses the live database through the app context, the same way `ownerSession.ts` does.
export async function seedInvitation(
  email: string,
  role: "accountant" | "assistant" = "accountant"
): Promise<SeededInvitation> {
  const { database, schema } = await loadAppContext()

  const owner = await database.query.members.findFirst({
    where: eq(schema.members.role, "owner"),
    columns: { userId: true, organizationId: true }
  })

  if (!owner) {
    throw new Error(
      "No owner organization found; register and complete setup before seeding an invitation."
    )
  }

  const normalizedEmail = email.toLowerCase()

  const [invitation] = await database
    .insert(schema.invitations)
    .values({
      email: normalizedEmail,
      organizationId: owner.organizationId,
      inviterId: owner.userId,
      role,
      status: "pending",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000)
    })
    .returning({ id: schema.invitations.id })

  if (!invitation) throw new Error("Failed to seed the invitation")

  return { invitationId: invitation.id, email: normalizedEmail }
}

// Clears any prior invitee so the flow can run again on an instance that already has an owner: the
// unique email would otherwise reject the sign-up. Deleting the user cascades its membership,
// account and sessions; the invitation references the invitee only by email, so it is removed by
// email separately.
export async function removeInvitee(email: string): Promise<void> {
  const { database, schema } = await loadAppContext()

  const normalizedEmail = email.toLowerCase()

  const user = await database.query.users.findFirst({
    where: eq(schema.users.email, normalizedEmail),
    columns: { id: true }
  })

  if (user) {
    await database.delete(schema.users).where(eq(schema.users.id, user.id))
  }

  await database.delete(schema.invitations).where(eq(schema.invitations.email, normalizedEmail))
}
