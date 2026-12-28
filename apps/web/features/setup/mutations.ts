"use server"

import { revalidatePath } from "next/cache"

import { headers } from "next/headers"

import { t } from "@/lib/i18n/server"

import { auth } from "@/lib/auth"

import { logger } from "@/lib/logger"

import { getIpAddress } from "@/lib/utils"

import { database } from "@/database"

import { saveSettingsWithCurrency } from "./defaultCurrency"
import { businessProfileSchema } from "./schemas"

export async function saveBusinessProfile(
  input: unknown
): Promise<{ data: { success: true } } | { error: string }> {
  const requestHeaders = await headers()

  const session = await auth.api.getSession({ headers: requestHeaders })

  if (!session) return { error: t("errors.unauthorized") }

  const parsed = businessProfileSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { businessName, businessEmail, businessTaxId, businessCountry, defaultCurrency } =
    parsed.data

  try {
    // Before the settings are written: a change of the default currency rescales the rates of the
    // clients too, and only the owner may do that.
    const hasOrganization = await activateOwnedOrganization(requestHeaders)

    // Whoever sets up an instance without an organization becomes its owner below.
    const saved = await saveSettingsWithCurrency(
      {
        userId: session.user.id,
        sessionId: session.session.id,
        role: "owner",
        ipAddress: getIpAddress(requestHeaders),
        userAgent: requestHeaders.get("user-agent")
      },
      {
        businessName,
        businessEmail: businessEmail || null,
        businessTaxId: businessTaxId || null,
        businessCountry,
        defaultCurrency
      }
    )

    if ("error" in saved) return saved

    if (!hasOrganization)
      await createOwnedOrganization({
        headers: requestHeaders,
        userId: session.user.id,
        businessName
      })
  } catch (error) {
    logger.error(
      { action: "saveBusinessProfile", userId: session.user.id, err: error },
      "Business profile write failed"
    )

    return { error: t("errors.somethingWentWrong") }
  }

  revalidatePath("/setup")
  revalidatePath("/")

  return { data: { success: true } }
}

async function activateOwnedOrganization(headers: Headers): Promise<boolean> {
  // Read-only setup gate: Better Auth has no single-instance organization lookup helper.
  const organization = await database.query.organizations.findFirst({
    columns: { id: true }
  })

  if (!organization) return false

  await auth.api.setActiveOrganization({
    headers,
    body: {
      organizationId: organization.id
    }
  })

  const activeMemberRole = await auth.api.getActiveMemberRole({
    headers,
    query: {
      organizationId: organization.id
    }
  })

  // Setup is reachable by any signed-in user whose instance is not finished, so a non-owner
  // reaching an organization that already exists is refused rather than promoted. `auth.md` bars
  // repairing or creating a membership here: only Better Auth's organization APIs grant roles.
  if (activeMemberRole.role !== "owner") {
    throw new Error("Setup user is not the organization owner")
  }

  return true
}

type CreateOwnedOrganizationInput = {
  headers: Headers
  userId: string
  businessName: string
}

async function createOwnedOrganization({
  headers,
  userId,
  businessName
}: CreateOwnedOrganizationInput): Promise<void> {
  // Create the single organization as a system action: no session headers and `body.userId` is the
  // one server-side path that organization creation stays open on, and it makes the caller the
  // owner member (`creatorRole: "owner"` in lib/auth/index.ts).
  const organization = await auth.api.createOrganization({
    body: {
      name: businessName,
      slug: createOrganizationSlug(businessName),
      userId
    }
  })

  await auth.api.setActiveOrganization({
    headers,
    body: {
      organizationId: organization.id
    }
  })
}

function createOrganizationSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

  return slug || "remit"
}
