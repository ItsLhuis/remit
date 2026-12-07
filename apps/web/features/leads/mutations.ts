"use server"

import { revalidatePath } from "next/cache"

import { headers } from "next/headers"

import { and, eq, isNotNull, isNull } from "drizzle-orm"

import { t } from "@/lib/i18n/server"

import { auth } from "@/lib/auth"
import { toSessionAuditEntry, type SessionAuditEntry } from "@/lib/auth/auditContext"
import { getCurrentRole, type Role } from "@/lib/auth/session"

import { writeAuditEntryBestEffort } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { getIpAddress } from "@/lib/utils"

import { database } from "@/database"
import { leads } from "@/database/schema"

import { createClient } from "@/features/clients/server"

import {
  emitLeadConverted,
  emitLeadCreated,
  emitLeadDeleted,
  emitLeadStageChanged,
  emitLeadUpdated
} from "./events"
import { toLeadFormData } from "./queries"
import {
  convertLeadSchema,
  createLeadSchema,
  leadIdSchema,
  updateLeadSchema,
  updateLeadStatusSchema,
  type CreateLeadValues,
  type UpdateLeadValues
} from "./schemas"
import { canTransitionLeadStatus } from "./services"
import { type LeadFormData } from "./types"

export type LeadMutationResult = { data: { lead: LeadFormData } } | { error: string }

export type DeleteLeadResult = { data: { id: string } } | { error: string }

export type ConvertLeadResult = { data: { clientId: string } } | { error: string }

type LeadWriteContext = {
  userId: string
  sessionId: string
  role: Role
  ipAddress: string | null
  userAgent: string | null
}

type LeadWriteGate = { context: LeadWriteContext } | { error: string }

type LeadAuditField = "firstName" | "lastName" | "company" | "email" | "phone" | "source"

const leadsPath = "/leads"

const auditFields = [
  "firstName",
  "lastName",
  "company",
  "email",
  "phone",
  "source"
] as const satisfies readonly LeadAuditField[]

export async function createLead(input: unknown): Promise<LeadMutationResult> {
  const gate = await requireLeadWrite()

  if ("error" in gate) return gate

  const parsed = createLeadSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [createdLead] = await database
      .insert(leads)
      .values({ ...toLeadProfileValues(parsed.data), status: parsed.data.status })
      .returning()

    if (!createdLead) throw new Error("Lead insert returned no row")

    const changedFields = getCreatedAuditFields(parsed.data)

    await writeAuditEntryBestEffort("lead.created", {
      ...toLeadAuditEntry(context, createdLead.id),
      metadata: {
        changedFields,
        status: createdLead.status
      }
    })
    await emitLeadCreated({ leadId: createdLead.id, userId: context.userId })

    revalidatePath(leadsPath)

    return { data: { lead: toLeadFormData(createdLead) } }
  } catch (error) {
    return handleLeadActionError(error, {
      action: "createLead",
      userId: context.userId,
      fallbackMessage: t("leads.errors.createFailed")
    })
  }
}

export async function updateLead(input: unknown): Promise<LeadMutationResult> {
  const gate = await requireLeadWrite()

  if ("error" in gate) return gate

  const parsed = updateLeadSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existingLead = await database.query.leads.findFirst({
      where: and(eq(leads.id, parsed.data.id), isNull(leads.deletedAt))
    })

    if (!existingLead) throw new ExpectedLeadError(t("leads.errors.notFound"))

    const [updatedLead] = await database
      .update(leads)
      .set(toLeadProfileValues(parsed.data))
      .where(and(eq(leads.id, parsed.data.id), isNull(leads.deletedAt)))
      .returning()

    if (!updatedLead) throw new ExpectedLeadError(t("leads.errors.notFound"))

    const changedFields = getUpdatedAuditFields(existingLead, parsed.data)

    await writeAuditEntryBestEffort("lead.updated", {
      ...toLeadAuditEntry(context, updatedLead.id),
      metadata: { changedFields }
    })
    await emitLeadUpdated({ leadId: updatedLead.id, userId: context.userId, changedFields })

    revalidatePath(leadsPath)
    revalidatePath(`${leadsPath}/${updatedLead.id}`)

    return { data: { lead: toLeadFormData(updatedLead) } }
  } catch (error) {
    return handleLeadActionError(error, {
      action: "updateLead",
      userId: context.userId,
      leadId: parsed.data.id,
      fallbackMessage: t("leads.errors.updateFailed")
    })
  }
}

export async function updateLeadStatus(input: unknown): Promise<LeadMutationResult> {
  const gate = await requireLeadWrite()

  if ("error" in gate) return gate

  const parsed = updateLeadStatusSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existingLead = await database.query.leads.findFirst({
      where: and(eq(leads.id, parsed.data.id), isNull(leads.deletedAt))
    })

    if (!existingLead) throw new ExpectedLeadError(t("leads.errors.notFound"))

    const transition = canTransitionLeadStatus(existingLead.status, parsed.data.status)

    if (!transition.allowed) throw new ExpectedLeadError(t("leads.errors.invalidTransition"))

    const lostReason = parsed.data.status === "lost" ? parsed.data.lostReason : null

    const [updatedLead] = await database
      .update(leads)
      .set({ status: transition.nextStatus, lostReason })
      .where(and(eq(leads.id, parsed.data.id), isNull(leads.deletedAt)))
      .returning()

    if (!updatedLead) throw new ExpectedLeadError(t("leads.errors.notFound"))

    await writeAuditEntryBestEffort("lead.stage_changed", {
      ...toLeadAuditEntry(context, updatedLead.id),
      metadata: {
        from: existingLead.status,
        to: updatedLead.status
      }
    })
    await emitLeadStageChanged({
      leadId: updatedLead.id,
      userId: context.userId,
      from: existingLead.status,
      to: updatedLead.status
    })

    revalidatePath(leadsPath)
    revalidatePath(`${leadsPath}/${updatedLead.id}`)

    return { data: { lead: toLeadFormData(updatedLead) } }
  } catch (error) {
    return handleLeadActionError(error, {
      action: "updateLeadStatus",
      userId: context.userId,
      leadId: parsed.data.id,
      fallbackMessage: t("leads.errors.updateFailed")
    })
  }
}

export async function convertLeadToClient(input: unknown): Promise<ConvertLeadResult> {
  const gate = await requireLeadWrite()

  if ("error" in gate) return gate

  const parsed = convertLeadSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existingLead = await database.query.leads.findFirst({
      where: and(eq(leads.id, parsed.data.id), isNull(leads.deletedAt))
    })

    if (!existingLead) throw new ExpectedLeadError(t("leads.errors.notFound"))

    if (existingLead.convertedToClientId) {
      throw new ExpectedLeadError(t("leads.errors.alreadyConverted"))
    }

    // Goes through the `createClient` action rather than inserting into `clients` directly, so a
    // converted lead produces exactly the same validation, audit entry and `client.created` event
    // as a hand-created client. Inlining the insert here would silently skip all three.
    const clientResult = await createClient({
      name: parsed.data.name,
      email: existingLead.email,
      phone: existingLead.phone ?? "",
      currency: parsed.data.currency,
      locale: "",
      taxId: "",
      addressLine1: "",
      addressLine2: "",
      city: "",
      state: "",
      postalCode: "",
      country: "",
      notes: "",
      website: "",
      defaultHourlyRate: ""
    })

    if ("error" in clientResult) return { error: clientResult.error }

    const clientId = clientResult.data.client.id

    const [convertedLead] = await database
      .update(leads)
      .set({ convertedAt: new Date(), convertedToClientId: clientId })
      .where(and(eq(leads.id, parsed.data.id), isNull(leads.deletedAt)))
      .returning({ id: leads.id })

    if (!convertedLead) throw new ExpectedLeadError(t("leads.errors.notFound"))

    await writeAuditEntryBestEffort("lead.converted", {
      ...toLeadAuditEntry(context, convertedLead.id),
      metadata: { clientId }
    })
    await emitLeadConverted({ leadId: convertedLead.id, userId: context.userId, clientId })

    revalidatePath(leadsPath)
    revalidatePath(`${leadsPath}/${convertedLead.id}`)
    revalidatePath("/clients")

    return { data: { clientId } }
  } catch (error) {
    return handleLeadActionError(error, {
      action: "convertLeadToClient",
      userId: context.userId,
      leadId: parsed.data.id,
      fallbackMessage: t("leads.errors.convertFailed")
    })
  }
}

export async function restoreLead(input: unknown): Promise<DeleteLeadResult> {
  const gate = await requireLeadDelete()

  if ("error" in gate) return gate

  const parsed = leadIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [restored] = await database
      .update(leads)
      .set({ deletedAt: null })
      .where(and(eq(leads.id, parsed.data.id), isNotNull(leads.deletedAt)))
      .returning({ id: leads.id })

    if (!restored) throw new ExpectedLeadError(t("leads.errors.notFound"))

    await writeAuditEntryBestEffort("lead.restored", {
      ...toLeadAuditEntry(context, restored.id),
      metadata: {}
    })

    revalidatePath(leadsPath)
    revalidatePath(`${leadsPath}/${restored.id}`)

    return { data: { id: restored.id } }
  } catch (error) {
    return handleLeadActionError(error, {
      action: "restoreLead",
      userId: context.userId,
      leadId: parsed.data.id,
      fallbackMessage: t("trash.errors.restoreFailed")
    })
  }
}

export async function softDeleteLead(input: unknown): Promise<DeleteLeadResult> {
  const gate = await requireLeadDelete()

  if ("error" in gate) return gate

  const parsed = leadIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [deletedLead] = await database
      .update(leads)
      .set({ deletedAt: new Date() })
      .where(and(eq(leads.id, parsed.data.id), isNull(leads.deletedAt)))
      .returning({ id: leads.id })

    if (!deletedLead) throw new ExpectedLeadError(t("leads.errors.notFound"))

    await writeAuditEntryBestEffort("lead.deleted", {
      ...toLeadAuditEntry(context, deletedLead.id),
      metadata: { softDeleted: true }
    })
    await emitLeadDeleted({ leadId: deletedLead.id, userId: context.userId })

    revalidatePath(leadsPath)
    revalidatePath(`${leadsPath}/${deletedLead.id}`)

    return { data: { id: deletedLead.id } }
  } catch (error) {
    return handleLeadActionError(error, {
      action: "softDeleteLead",
      userId: context.userId,
      leadId: parsed.data.id,
      fallbackMessage: t("leads.errors.deleteFailed")
    })
  }
}

async function requireLeadWrite(): Promise<LeadWriteGate> {
  const gate = await getLeadActionContext()

  if ("error" in gate) return gate

  if (gate.context.role !== "owner" && gate.context.role !== "assistant") {
    return { error: t("errors.forbidden") }
  }

  return gate
}

async function requireLeadDelete(): Promise<LeadWriteGate> {
  const gate = await getLeadActionContext()

  if ("error" in gate) return gate

  if (gate.context.role !== "owner") return { error: t("errors.forbidden") }

  return gate
}

async function getLeadActionContext(): Promise<LeadWriteGate> {
  const requestHeaders = await headers()
  const session = await auth.api.getSession({ headers: requestHeaders })

  if (!session) return { error: t("errors.unauthorized") }

  const role = await getCurrentRole({ headers: requestHeaders, userId: session.user.id })

  if (!isRole(role)) return { error: t("errors.forbidden") }

  return {
    context: {
      userId: session.user.id,
      sessionId: session.session.id,
      role,
      ipAddress: getIpAddress(requestHeaders),
      userAgent: requestHeaders.get("user-agent")
    }
  }
}

function toLeadAuditEntry(context: LeadWriteContext, leadId: string): SessionAuditEntry {
  return toSessionAuditEntry(context, { type: "lead", id: leadId })
}

function toLeadProfileValues(
  values: CreateLeadValues | UpdateLeadValues
): typeof leads.$inferInsert {
  return {
    firstName: emptyToNull(values.firstName),
    lastName: emptyToNull(values.lastName),
    company: emptyToNull(values.company),
    email: values.email,
    phone: emptyToNull(values.phone),
    source: emptyToNull(values.source),
    notes: emptyToNull(values.notes),
    lostReason: emptyToNull(values.lostReason)
  }
}

function getCreatedAuditFields(values: CreateLeadValues): LeadAuditField[] {
  return auditFields.filter((field) => values[field].trim().length > 0)
}

function getUpdatedAuditFields(
  existingLead: typeof leads.$inferSelect,
  values: UpdateLeadValues
): LeadAuditField[] {
  return auditFields.filter((field) => (existingLead[field] ?? "") !== values[field].trim())
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim()

  return trimmed.length > 0 ? trimmed : null
}

function handleLeadActionError(
  error: unknown,
  {
    action,
    userId,
    leadId,
    fallbackMessage
  }: { action: string; userId: string | null; leadId?: string; fallbackMessage: string }
): { error: string } {
  if (error instanceof ExpectedLeadError) return { error: error.message }

  logger.error({ action, userId, leadId, err: error }, "Lead action failed")

  return { error: fallbackMessage }
}

function isRole(value: string | null | undefined): value is Role {
  return value === "owner" || value === "accountant" || value === "assistant"
}

class ExpectedLeadError extends Error {}
