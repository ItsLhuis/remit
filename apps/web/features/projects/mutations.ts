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

import { convertTypedAmount, getIpAddress, RefusedAmountError } from "@/lib/utils"

import { database } from "@/database"
import {
  clients,
  contracts,
  expenses,
  invoices,
  projects,
  proposals,
  recurringInvoices
} from "@/database/schema"

import { getClient } from "@/features/clients/server"

import { resolveRestoreBlocker } from "@/features/trash"

import {
  emitProjectCreated,
  emitProjectDeleted,
  emitProjectStatusChanged,
  emitProjectUpdated
} from "./events"
import { getProjectForEdit } from "./queries"
import {
  createProjectSchema,
  projectIdSchema,
  updateProjectSchema,
  updateProjectStatusSchema,
  type CreateProjectValues,
  type UpdateProjectValues
} from "./schemas"
import { canTransitionProjectStatus } from "./services"
import { type ProjectFormData } from "./types"

export type ProjectMutationResult = { data: { project: ProjectFormData } } | { error: string }

export type DeleteProjectResult = { data: { id: string } } | { error: string }

type ProjectWriteContext = {
  userId: string
  sessionId: string
  role: Role
  ipAddress: string | null
  userAgent: string | null
}

type ProjectWriteGate = { context: ProjectWriteContext } | { error: string }

type ProjectWriteValues = {
  clientId: string
  name: string
  budgetCents: number | null
  hourlyRateCents: number | null
  startDate: Date | null
  endDate: Date | null
  description: string | null
}

const AUDIT_FIELDS = [
  "clientId",
  "name",
  "budgetCents",
  "hourlyRateCents",
  "startDate",
  "endDate",
  "description"
] as const

const projectsPath = "/projects"

export async function createProject(input: unknown): Promise<ProjectMutationResult> {
  const gate = await requireProjectWrite()

  if ("error" in gate) return gate

  const parsed = createProjectSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const client = await getClient({ id: parsed.data.clientId })

    if (!client) throw new ExpectedProjectError(t("projects.errors.clientNotFound"))

    const writeValues = toProjectWriteValues(parsed.data, client.currency)

    const [createdProject] = await database
      .insert(projects)
      // Currency is taken from the client rather than the submitted form: a new project's money is
      // denominated in the currency its client is billed in, so it is never user-editable here.
      .values({ ...writeValues, currency: client.currency, status: parsed.data.status })
      .returning({ id: projects.id })

    if (!createdProject) throw new Error("Project insert returned no row")

    await writeAuditEntryBestEffort("project.created", {
      ...toProjectAuditEntry(context, createdProject.id),
      metadata: {
        changedFields: getPopulatedProjectFields(writeValues),
        status: parsed.data.status
      }
    })
    await emitProjectCreated({ projectId: createdProject.id, userId: context.userId })

    revalidatePath(projectsPath)
    revalidatePath(`/clients/${client.id}`)

    return await loadProjectResult(createdProject.id)
  } catch (error) {
    return handleProjectActionError(error, {
      action: "createProject",
      userId: context.userId,
      fallbackMessage: t("projects.errors.createFailed")
    })
  }
}

export async function updateProject(input: unknown): Promise<ProjectMutationResult> {
  const gate = await requireProjectWrite()

  if ("error" in gate) return gate

  const parsed = updateProjectSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existingProject = await database.query.projects.findFirst({
      where: and(eq(projects.id, parsed.data.id), isNull(projects.deletedAt))
    })

    if (!existingProject) throw new ExpectedProjectError(t("projects.errors.notFound"))

    const client = await getClient({ id: parsed.data.clientId })

    if (!client) throw new ExpectedProjectError(t("projects.errors.clientNotFound"))

    const isMoving = existingProject.clientId !== client.id

    if (isMoving && (await hasFinancialRecords(existingProject.id))) {
      throw new ExpectedProjectError(t("projects.errors.clientChangeBlocked"))
    }

    // Only a move takes the client's currency. The client may have changed its own since the
    // project was created, and saving the project must not put its rates and logged time into it.
    const currency = isMoving ? client.currency : existingProject.currency
    const writeValues = toProjectWriteValues(parsed.data, currency)

    const [updatedProject] = await database
      .update(projects)
      .set({ ...writeValues, ...(isMoving ? { currency } : {}) })
      .where(and(eq(projects.id, parsed.data.id), isNull(projects.deletedAt)))
      .returning({ id: projects.id })

    if (!updatedProject) throw new ExpectedProjectError(t("projects.errors.notFound"))

    const changedFields = getChangedProjectFields(existingProject, writeValues)

    await writeAuditEntryBestEffort("project.updated", {
      ...toProjectAuditEntry(context, updatedProject.id),
      metadata: { changedFields }
    })
    await emitProjectUpdated({
      projectId: updatedProject.id,
      userId: context.userId,
      changedFields
    })

    revalidatePath(projectsPath)
    revalidatePath(`${projectsPath}/${updatedProject.id}`)
    revalidatePath(`/clients/${client.id}`)

    return await loadProjectResult(updatedProject.id)
  } catch (error) {
    return handleProjectActionError(error, {
      action: "updateProject",
      userId: context.userId,
      projectId: parsed.data.id,
      fallbackMessage: t("projects.errors.updateFailed")
    })
  }
}

export async function updateProjectStatus(input: unknown): Promise<ProjectMutationResult> {
  const gate = await requireProjectWrite()

  if ("error" in gate) return gate

  const parsed = updateProjectStatusSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existingProject = await database.query.projects.findFirst({
      where: and(eq(projects.id, parsed.data.id), isNull(projects.deletedAt))
    })

    if (!existingProject) throw new ExpectedProjectError(t("projects.errors.notFound"))

    const transition = canTransitionProjectStatus(existingProject.status, parsed.data.status)

    if (!transition.allowed) throw new ExpectedProjectError(t("projects.errors.invalidTransition"))

    const [updatedProject] = await database
      .update(projects)
      .set({ status: transition.nextStatus })
      .where(and(eq(projects.id, parsed.data.id), isNull(projects.deletedAt)))
      .returning({ id: projects.id, status: projects.status })

    if (!updatedProject) throw new ExpectedProjectError(t("projects.errors.notFound"))

    await writeAuditEntryBestEffort("project.status_changed", {
      ...toProjectAuditEntry(context, updatedProject.id),
      metadata: {
        from: existingProject.status,
        to: updatedProject.status
      }
    })
    await emitProjectStatusChanged({
      projectId: updatedProject.id,
      userId: context.userId,
      from: existingProject.status,
      to: updatedProject.status
    })

    revalidatePath(projectsPath)
    revalidatePath(`${projectsPath}/${updatedProject.id}`)

    return await loadProjectResult(updatedProject.id)
  } catch (error) {
    return handleProjectActionError(error, {
      action: "updateProjectStatus",
      userId: context.userId,
      projectId: parsed.data.id,
      fallbackMessage: t("projects.errors.updateFailed")
    })
  }
}

export async function restoreProject(input: unknown): Promise<DeleteProjectResult> {
  const gate = await requireProjectDelete()

  if ("error" in gate) return gate

  const parsed = projectIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [existing] = await database
      .select({
        id: projects.id,
        clientId: projects.clientId,
        clientDeletedAt: clients.deletedAt
      })
      .from(projects)
      .leftJoin(clients, eq(clients.id, projects.clientId))
      .where(and(eq(projects.id, parsed.data.id), isNotNull(projects.deletedAt)))

    if (!existing) throw new ExpectedProjectError(t("projects.errors.notFound"))

    const blocker = resolveRestoreBlocker([
      { label: t("trash.entities.client"), deletedAt: existing.clientDeletedAt }
    ])

    if (blocker) {
      throw new ExpectedProjectError(t("trash.errors.restoreBlocked", { parent: blocker }))
    }

    const [restored] = await database
      .update(projects)
      .set({ deletedAt: null })
      .where(and(eq(projects.id, existing.id), isNotNull(projects.deletedAt)))
      .returning({ id: projects.id, clientId: projects.clientId })

    if (!restored) throw new ExpectedProjectError(t("projects.errors.notFound"))

    await writeAuditEntryBestEffort("project.restored", {
      ...toProjectAuditEntry(context, restored.id),
      metadata: {
        clientId: restored.clientId
      }
    })

    revalidatePath(projectsPath)
    revalidatePath(`${projectsPath}/${restored.id}`)
    revalidatePath(`/clients/${restored.clientId}`)

    return { data: { id: restored.id } }
  } catch (error) {
    return handleProjectActionError(error, {
      action: "restoreProject",
      userId: context.userId,
      projectId: parsed.data.id,
      fallbackMessage: t("trash.errors.restoreFailed")
    })
  }
}

export async function softDeleteProject(input: unknown): Promise<DeleteProjectResult> {
  const gate = await requireProjectDelete()

  if ("error" in gate) return gate

  const parsed = projectIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [deletedProject] = await database
      .update(projects)
      .set({ deletedAt: new Date() })
      .where(and(eq(projects.id, parsed.data.id), isNull(projects.deletedAt)))
      .returning({ id: projects.id, clientId: projects.clientId })

    if (!deletedProject) throw new ExpectedProjectError(t("projects.errors.notFound"))

    await writeAuditEntryBestEffort("project.deleted", {
      ...toProjectAuditEntry(context, deletedProject.id),
      metadata: { softDeleted: true }
    })
    await emitProjectDeleted({ projectId: deletedProject.id, userId: context.userId })

    revalidatePath(projectsPath)
    revalidatePath(`${projectsPath}/${deletedProject.id}`)
    revalidatePath(`/clients/${deletedProject.clientId}`)

    return { data: { id: deletedProject.id } }
  } catch (error) {
    return handleProjectActionError(error, {
      action: "softDeleteProject",
      userId: context.userId,
      projectId: parsed.data.id,
      fallbackMessage: t("projects.errors.deleteFailed")
    })
  }
}

// The user-facing half of the re-parent rule. `fk_<table>_project_client`'s `ON UPDATE RESTRICT`
// already refuses the write, but a raw foreign-key error is not something a user may ever see
// (`errors.md`), and the database cannot say which records are in the way. Soft-deleted rows count:
// they still hold the old `client_id` and would be restored pointing at the wrong client.
async function hasFinancialRecords(projectId: string): Promise<boolean> {
  const [invoiceRow, expenseRow, contractRow, scheduleRow, proposalRow] = await Promise.all([
    database.query.invoices.findFirst({
      columns: { id: true },
      where: eq(invoices.projectId, projectId)
    }),
    database.query.expenses.findFirst({
      columns: { id: true },
      where: eq(expenses.projectId, projectId)
    }),
    database.query.contracts.findFirst({
      columns: { id: true },
      where: eq(contracts.projectId, projectId)
    }),
    database.query.recurringInvoices.findFirst({
      columns: { id: true },
      where: eq(recurringInvoices.projectId, projectId)
    }),
    database.query.proposals.findFirst({
      columns: { id: true },
      where: eq(proposals.projectId, projectId)
    })
  ])

  return Boolean(invoiceRow ?? expenseRow ?? contractRow ?? scheduleRow ?? proposalRow)
}

async function loadProjectResult(projectId: string): Promise<ProjectMutationResult> {
  const project = await getProjectForEdit({ id: projectId })

  if (!project) throw new ExpectedProjectError(t("projects.errors.notFound"))

  return { data: { project } }
}

async function requireProjectWrite(): Promise<ProjectWriteGate> {
  const gate = await getProjectActionContext()

  if ("error" in gate) return gate

  if (gate.context.role !== "owner" && gate.context.role !== "assistant") {
    return { error: t("errors.forbidden") }
  }

  return gate
}

async function requireProjectDelete(): Promise<ProjectWriteGate> {
  const gate = await getProjectActionContext()

  if ("error" in gate) return gate

  if (gate.context.role !== "owner") return { error: t("errors.forbidden") }

  return gate
}

async function getProjectActionContext(): Promise<ProjectWriteGate> {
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

function toProjectAuditEntry(context: ProjectWriteContext, projectId: string): SessionAuditEntry {
  return toSessionAuditEntry(context, { type: "project", id: projectId })
}

function toProjectWriteValues(
  values: CreateProjectValues | UpdateProjectValues,
  currency: string
): ProjectWriteValues {
  return {
    clientId: values.clientId,
    name: values.name,
    budgetCents: convertTypedAmount(values.budget, currency),
    hourlyRateCents: convertTypedAmount(values.hourlyRate, currency),
    startDate: values.startDate,
    endDate: values.endDate,
    description: emptyToNull(values.description)
  }
}

function getPopulatedProjectFields(values: ProjectWriteValues): string[] {
  return AUDIT_FIELDS.filter((field) => {
    const value = values[field]

    return value !== null && value !== ""
  })
}

function getChangedProjectFields(
  existing: typeof projects.$inferSelect,
  next: ProjectWriteValues
): string[] {
  return AUDIT_FIELDS.filter((field) => !isSameValue(existing[field], next[field]))
}

function isSameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()

  if (a instanceof Date || b instanceof Date) return false

  return (a ?? null) === (b ?? null)
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim()

  return trimmed.length > 0 ? trimmed : null
}

function handleProjectActionError(
  error: unknown,
  {
    action,
    userId,
    projectId,
    fallbackMessage
  }: { action: string; userId: string | null; projectId?: string; fallbackMessage: string }
): { error: string } {
  if (error instanceof ExpectedProjectError) return { error: error.message }
  if (error instanceof RefusedAmountError) return { error: error.message }

  logger.error({ action, userId, projectId, err: error }, "Project action failed")

  return { error: fallbackMessage }
}

function isRole(value: string | null | undefined): value is Role {
  return value === "owner" || value === "accountant" || value === "assistant"
}

class ExpectedProjectError extends Error {}
