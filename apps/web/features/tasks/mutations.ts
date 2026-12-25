"use server"

import { revalidatePath } from "next/cache"

import { headers } from "next/headers"

import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm"

import { t } from "@/lib/i18n/server"

import { auth } from "@/lib/auth"
import { toSessionAuditEntry, type SessionAuditEntry } from "@/lib/auth/auditContext"
import { getCurrentRole, type Role } from "@/lib/auth/session"

import { writeAuditEntry, writeAuditEntryBestEffort } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { convertTypedAmount, getIpAddress, RefusedAmountError } from "@/lib/utils"

import { database } from "@/database"
import { lockProject, type LockedProject } from "@/database/projectLock"
import { projects, tasks } from "@/database/schema"

import { resolveRestoreBlocker } from "@/features/trash"

import { emitTaskCreated, emitTaskDeleted, emitTaskStatusChanged, emitTaskUpdated } from "./events"
import { getTaskForEdit } from "./queries"
import {
  createTaskSchema,
  reorderTaskSchema,
  taskIdSchema,
  updateTaskSchema,
  updateTaskStatusSchema,
  type CreateTaskValues,
  type UpdateTaskValues
} from "./schemas"
import {
  canTransitionTaskStatus,
  getInitialTaskPosition,
  planTaskReorder,
  type TaskPositionUpdate
} from "./services"
import { type TaskFormData } from "./types"

export type TaskMutationResult = { data: { task: TaskFormData } } | { error: string }

export type DeleteTaskResult = { data: { id: string } } | { error: string }

type TaskWriteContext = {
  userId: string
  sessionId: string
  role: Role
  ipAddress: string | null
  userAgent: string | null
}

type TaskWriteGate = { context: TaskWriteContext } | { error: string }

type TaskTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

type TaskWriteValues = {
  title: string
  description: string | null
  status: CreateTaskValues["status"]
  priority: CreateTaskValues["priority"]
  dueAt: Date | null
  hourlyRateCents: number | null
}

const AUDIT_FIELDS = [
  "title",
  "description",
  "status",
  "priority",
  "dueAt",
  "hourlyRateCents"
] as const

export async function createTask(input: unknown): Promise<TaskMutationResult> {
  const gate = await requireTaskWrite()

  if ("error" in gate) return gate

  const parsed = createTaskSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const createdTask = await database.transaction(async (transaction) => {
      const project = await lockTaskProject(transaction, parsed.data.projectId)

      if (project.deletedAt) throw new ExpectedTaskError(t("tasks.errors.projectNotFound"))

      const writeValues = toTaskWriteValues(parsed.data, project.currency)
      const position = await getNextColumnPosition(transaction, project.id, writeValues.status)

      const [inserted] = await transaction
        .insert(tasks)
        .values({
          projectId: project.id,
          title: writeValues.title,
          description: writeValues.description,
          status: writeValues.status,
          priority: writeValues.priority,
          dueAt: writeValues.dueAt,
          completedAt: writeValues.status === "done" ? new Date() : null,
          position,
          hourlyRateCents: writeValues.hourlyRateCents
        })
        .returning({ id: tasks.id, projectId: tasks.projectId })

      if (!inserted) throw new Error("Task insert returned no row")

      await writeAuditEntry(transaction, "task.created", {
        ...toTaskAuditEntry(context, inserted.id),
        metadata: {
          projectId: inserted.projectId,
          status: writeValues.status
        }
      })

      return inserted
    })

    await emitTaskCreated({
      taskId: createdTask.id,
      projectId: createdTask.projectId,
      userId: context.userId
    })

    revalidateTaskPaths(createdTask.projectId)

    return await loadTaskResult(createdTask.id)
  } catch (error) {
    return handleTaskActionError(error, {
      action: "createTask",
      userId: context.userId,
      fallbackMessage: t("tasks.errors.createFailed")
    })
  }
}

export async function updateTask(input: unknown): Promise<TaskMutationResult> {
  const gate = await requireTaskWrite()

  if ("error" in gate) return gate

  const parsed = updateTaskSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const updatedTask = await database.transaction(async (transaction) => {
      const [named] = await transaction
        .select({ projectId: tasks.projectId })
        .from(tasks)
        .where(and(eq(tasks.id, parsed.data.id), isNull(tasks.deletedAt)))

      if (!named) throw new ExpectedTaskError(t("tasks.errors.notFound"))

      const project = await lockTaskProject(transaction, named.projectId)
      const writeValues = toTaskWriteValues(parsed.data, project.currency)

      // Read again behind the lock, so that `changedFields` compares with the task as the write
      // that held the project before this one left it.
      const existing = await transaction.query.tasks.findFirst({
        where: and(eq(tasks.id, parsed.data.id), isNull(tasks.deletedAt))
      })

      if (!existing) throw new ExpectedTaskError(t("tasks.errors.notFound"))

      const [updated] = await transaction
        .update(tasks)
        .set({
          title: writeValues.title,
          description: writeValues.description,
          status: writeValues.status,
          priority: writeValues.priority,
          dueAt: writeValues.dueAt,
          hourlyRateCents: writeValues.hourlyRateCents,
          completedAt: writeValues.status === "done" ? (existing.completedAt ?? new Date()) : null
        })
        .where(and(eq(tasks.id, existing.id), isNull(tasks.deletedAt)))
        .returning({ id: tasks.id, projectId: tasks.projectId })

      if (!updated) throw new ExpectedTaskError(t("tasks.errors.notFound"))

      const changedFields = getChangedTaskFields(existing, writeValues)

      await writeAuditEntry(transaction, "task.updated", {
        ...toTaskAuditEntry(context, updated.id),
        metadata: {
          projectId: updated.projectId,
          changedFields
        }
      })

      return { ...updated, changedFields }
    })

    await emitTaskUpdated({
      taskId: updatedTask.id,
      projectId: updatedTask.projectId,
      userId: context.userId,
      changedFields: updatedTask.changedFields
    })

    revalidateTaskPaths(updatedTask.projectId)

    return await loadTaskResult(updatedTask.id)
  } catch (error) {
    return handleTaskActionError(error, {
      action: "updateTask",
      userId: context.userId,
      taskId: parsed.data.id,
      fallbackMessage: t("tasks.errors.updateFailed")
    })
  }
}

export async function updateTaskStatus(input: unknown): Promise<TaskMutationResult> {
  const gate = await requireTaskWrite()

  if ("error" in gate) return gate

  const parsed = updateTaskStatusSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existing = await database.query.tasks.findFirst({
      where: and(eq(tasks.id, parsed.data.id), isNull(tasks.deletedAt))
    })

    if (!existing) throw new ExpectedTaskError(t("tasks.errors.notFound"))

    const transition = canTransitionTaskStatus(existing.status, parsed.data.status)

    if (!transition.allowed) throw new ExpectedTaskError(t("tasks.errors.invalidTransition"))

    const position = await getNextColumnPosition(
      database,
      existing.projectId,
      transition.nextStatus
    )

    const [updatedTask] = await database
      .update(tasks)
      .set({
        status: transition.nextStatus,
        position,
        completedAt: transition.nextStatus === "done" ? new Date() : null
      })
      .where(and(eq(tasks.id, parsed.data.id), isNull(tasks.deletedAt)))
      .returning({ id: tasks.id, projectId: tasks.projectId, status: tasks.status })

    if (!updatedTask) throw new ExpectedTaskError(t("tasks.errors.notFound"))

    await writeAuditEntryBestEffort("task.status_changed", {
      ...toTaskAuditEntry(context, updatedTask.id),
      metadata: {
        projectId: updatedTask.projectId,
        from: existing.status,
        to: updatedTask.status
      }
    })
    await emitTaskStatusChanged({
      taskId: updatedTask.id,
      projectId: updatedTask.projectId,
      userId: context.userId,
      from: existing.status,
      to: updatedTask.status
    })

    revalidateTaskPaths(updatedTask.projectId)

    return await loadTaskResult(updatedTask.id)
  } catch (error) {
    return handleTaskActionError(error, {
      action: "updateTaskStatus",
      userId: context.userId,
      taskId: parsed.data.id,
      fallbackMessage: t("tasks.errors.updateFailed")
    })
  }
}

export async function reorderTask(input: unknown): Promise<TaskMutationResult> {
  const gate = await requireTaskWrite()

  if ("error" in gate) return gate

  const parsed = reorderTaskSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existing = await database.query.tasks.findFirst({
      where: and(eq(tasks.id, parsed.data.id), isNull(tasks.deletedAt))
    })

    if (!existing) throw new ExpectedTaskError(t("tasks.errors.notFound"))

    const siblings = await database
      .select({ id: tasks.id, position: tasks.position })
      .from(tasks)
      .where(
        and(
          eq(tasks.projectId, existing.projectId),
          eq(tasks.status, existing.status),
          isNull(tasks.deletedAt)
        )
      )
      .orderBy(asc(tasks.position), asc(tasks.createdAt))

    const updates = planTaskReorder(siblings, existing.id, parsed.data.toIndex)

    if (updates.length > 0) await writeTaskPositions(updates)

    await writeAuditEntryBestEffort("task.updated", {
      ...toTaskAuditEntry(context, existing.id),
      metadata: {
        projectId: existing.projectId,
        reordered: true,
        toIndex: parsed.data.toIndex
      }
    })

    revalidateTaskPaths(existing.projectId)

    return await loadTaskResult(existing.id)
  } catch (error) {
    return handleTaskActionError(error, {
      action: "reorderTask",
      userId: context.userId,
      taskId: parsed.data.id,
      fallbackMessage: t("tasks.errors.updateFailed")
    })
  }
}

export async function restoreTask(input: unknown): Promise<DeleteTaskResult> {
  const gate = await requireTaskDelete()

  if ("error" in gate) return gate

  const parsed = taskIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [existing] = await database
      .select({
        id: tasks.id,
        projectId: tasks.projectId,
        projectDeletedAt: projects.deletedAt
      })
      .from(tasks)
      .leftJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(eq(tasks.id, parsed.data.id), isNotNull(tasks.deletedAt)))

    if (!existing) throw new ExpectedTaskError(t("tasks.errors.notFound"))

    const blocker = resolveRestoreBlocker([
      { label: t("trash.entities.project"), deletedAt: existing.projectDeletedAt }
    ])

    if (blocker) {
      throw new ExpectedTaskError(t("trash.errors.restoreBlocked", { parent: blocker }))
    }

    const [restored] = await database
      .update(tasks)
      .set({ deletedAt: null })
      .where(and(eq(tasks.id, existing.id), isNotNull(tasks.deletedAt)))
      .returning({ id: tasks.id, projectId: tasks.projectId })

    if (!restored) throw new ExpectedTaskError(t("tasks.errors.notFound"))

    await writeAuditEntryBestEffort("task.restored", {
      ...toTaskAuditEntry(context, restored.id),
      metadata: {
        projectId: restored.projectId
      }
    })

    revalidateTaskPaths(restored.projectId)

    return { data: { id: restored.id } }
  } catch (error) {
    return handleTaskActionError(error, {
      action: "restoreTask",
      userId: context.userId,
      taskId: parsed.data.id,
      fallbackMessage: t("trash.errors.restoreFailed")
    })
  }
}

export async function softDeleteTask(input: unknown): Promise<DeleteTaskResult> {
  const gate = await requireTaskDelete()

  if ("error" in gate) return gate

  const parsed = taskIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [deletedTask] = await database
      .update(tasks)
      .set({ deletedAt: new Date() })
      .where(and(eq(tasks.id, parsed.data.id), isNull(tasks.deletedAt)))
      .returning({ id: tasks.id, projectId: tasks.projectId })

    if (!deletedTask) throw new ExpectedTaskError(t("tasks.errors.notFound"))

    await writeAuditEntryBestEffort("task.deleted", {
      ...toTaskAuditEntry(context, deletedTask.id),
      metadata: {
        projectId: deletedTask.projectId,
        softDeleted: true
      }
    })
    await emitTaskDeleted({
      taskId: deletedTask.id,
      projectId: deletedTask.projectId,
      userId: context.userId
    })

    revalidateTaskPaths(deletedTask.projectId)

    return { data: { id: deletedTask.id } }
  } catch (error) {
    return handleTaskActionError(error, {
      action: "softDeleteTask",
      userId: context.userId,
      taskId: parsed.data.id,
      fallbackMessage: t("tasks.errors.deleteFailed")
    })
  }
}

async function lockTaskProject(
  transaction: TaskTransaction,
  projectId: string
): Promise<LockedProject["project"]> {
  const locked = await lockProject(transaction, projectId)

  if (locked.status === "moved") {
    throw new ExpectedTaskError(t("projects.errors.clientJustChanged"))
  }

  if (locked.status === "notFound") {
    throw new ExpectedTaskError(t("tasks.errors.projectNotFound"))
  }

  return locked.project
}

async function writeTaskPositions(updates: TaskPositionUpdate[]): Promise<void> {
  const isUpdated = inArray(
    tasks.id,
    updates.map((update) => update.id)
  )

  await database.transaction(async (transaction) => {
    // An UPDATE locks its rows in the order it finds them, so a repack and a change of currency
    // could wait for each other (`database/projectLock.ts`).
    await transaction
      .select({ id: tasks.id })
      .from(tasks)
      .where(isUpdated)
      .orderBy(tasks.id)
      .for("no key update")

    // One statement with a CASE, because `planTaskReorder` may return a full repack of the column.
    await transaction
      .update(tasks)
      .set({
        position: sql`CASE ${sql.join(
          updates.map(
            (update) => sql`WHEN ${tasks.id} = ${update.id}::uuid THEN ${update.position}::integer`
          ),
          sql` `
        )} END`
      })
      .where(isUpdated)
  })
}

async function getNextColumnPosition(
  executor: Pick<typeof database, "select">,
  projectId: string,
  status: CreateTaskValues["status"]
): Promise<number> {
  const rows = await executor
    .select({ position: tasks.position })
    .from(tasks)
    .where(and(eq(tasks.projectId, projectId), eq(tasks.status, status), isNull(tasks.deletedAt)))

  return getInitialTaskPosition(rows.map((row) => row.position))
}

async function loadTaskResult(taskId: string): Promise<TaskMutationResult> {
  const task = await getTaskForEdit({ id: taskId })

  if (!task) throw new ExpectedTaskError(t("tasks.errors.notFound"))

  return { data: { task } }
}

async function requireTaskWrite(): Promise<TaskWriteGate> {
  const gate = await getTaskActionContext()

  if ("error" in gate) return gate

  if (gate.context.role !== "owner" && gate.context.role !== "assistant") {
    return { error: t("errors.forbidden") }
  }

  return gate
}

async function requireTaskDelete(): Promise<TaskWriteGate> {
  const gate = await getTaskActionContext()

  if ("error" in gate) return gate

  if (gate.context.role !== "owner") return { error: t("errors.forbidden") }

  return gate
}

async function getTaskActionContext(): Promise<TaskWriteGate> {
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

function toTaskAuditEntry(context: TaskWriteContext, taskId: string): SessionAuditEntry {
  return toSessionAuditEntry(context, { type: "task", id: taskId })
}

function toTaskWriteValues(
  values: CreateTaskValues | UpdateTaskValues,
  currency: string
): TaskWriteValues {
  return {
    title: values.title,
    description: emptyToNull(values.description),
    status: values.status,
    priority: values.priority,
    dueAt: values.dueDate,
    hourlyRateCents: convertTypedAmount(values.hourlyRate, currency)
  }
}

function getChangedTaskFields(
  existing: typeof tasks.$inferSelect,
  next: TaskWriteValues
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

function revalidateTaskPaths(projectId: string): void {
  revalidatePath(`/projects/${projectId}/tasks`)
  revalidatePath(`/projects/${projectId}`)
}

function handleTaskActionError(
  error: unknown,
  {
    action,
    userId,
    taskId,
    fallbackMessage
  }: { action: string; userId: string | null; taskId?: string; fallbackMessage: string }
): { error: string } {
  if (error instanceof ExpectedTaskError) return { error: error.message }
  if (error instanceof RefusedAmountError) return { error: error.message }

  logger.error({ action, userId, taskId, err: error }, "Task action failed")

  return { error: fallbackMessage }
}

function isRole(value: string | null | undefined): value is Role {
  return value === "owner" || value === "accountant" || value === "assistant"
}

class ExpectedTaskError extends Error {}
