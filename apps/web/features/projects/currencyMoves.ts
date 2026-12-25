import { and, eq, inArray, isNotNull } from "drizzle-orm"

import { t } from "@/lib/i18n/server"

import { toSessionAuditEntry, type SessionAuditContext } from "@/lib/auth/auditContext"

import { writeAuditEntry } from "@/lib/audit"

import { RefusedAmountError } from "@/lib/utils"

import { type database } from "@/database"
import { projects, tasks, timeEntries } from "@/database/schema"

import {
  planCurrencyMoves,
  planTaskRates,
  type InconvertibleAmount,
  type TaskRateMove
} from "./services"

type MoveTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

export type MovedProject = { id: string; changedFields: string[] }

// Moves the projects of a client to its new currency, in the transaction that changes it and that
// already holds the client (`lockClients` in `database/projectLock.ts`). Every read here sees what
// is in the trash too, because a project or a task can be restored, and so can a time entry.
//
// The caller emits `project.updated` for each one returned, once the transaction has committed.
export async function moveClientProjects(
  transaction: MoveTransaction,
  context: SessionAuditContext,
  { clientId, currency }: { clientId: string; currency: string }
): Promise<MovedProject[]> {
  const rows = await transaction
    .select({
      id: projects.id,
      name: projects.name,
      currency: projects.currency,
      budgetCents: projects.budgetCents,
      hourlyRateCents: projects.hourlyRateCents,
      deletedAt: projects.deletedAt
    })
    .from(projects)
    .where(eq(projects.clientId, clientId))
    .orderBy(projects.id)
    .for("no key update")

  if (rows.length === 0) return []

  // Only now, with the projects held: a timer that was being started has either stored its entry or
  // waits for the new currency.
  const projectIds = rows.map((project) => project.id)
  const timedProjectIds = await selectTimedProjectIds(transaction, projectIds)
  const ratedTasks = await lockRatedTasks(transaction, projectIds)

  const plan = planCurrencyMoves(
    rows.map((project) => ({
      ...project,
      hasTime: timedProjectIds.has(project.id),
      tasks: ratedTasks.filter((task) => task.projectId === project.id)
    })),
    currency
  )

  if (plan.outcome === "inconvertible") throw toRefusal(plan.amount, currency)

  for (const { id, budgetCents, hourlyRateCents, changedFields, taskRates } of plan.moves) {
    await transaction
      .update(projects)
      .set({ currency, budgetCents, hourlyRateCents })
      .where(eq(projects.id, id))

    await writeAuditEntry(transaction, "project.updated", {
      ...toSessionAuditEntry(context, { type: "project", id }),
      metadata: { changedFields }
    })

    await writeTaskRates(transaction, context, id, taskRates)
  }

  return plan.moves.map(({ id, changedFields }) => ({ id, changedFields }))
}

// For a project that takes the currency of another client. Its own budget and rate come from the
// form, and only the rates of its tasks have to follow.
export async function moveTaskRates(
  transaction: MoveTransaction,
  context: SessionAuditContext,
  project: typeof projects.$inferSelect,
  currency: string
): Promise<void> {
  const ratedTasks = await lockRatedTasks(transaction, [project.id])
  const plan = planTaskRates(project, ratedTasks, currency)

  if (plan.outcome === "inconvertible") throw toRefusal(plan.amount, currency)

  await writeTaskRates(transaction, context, project.id, plan.taskRates)
}

// Time in the trash counts: it can be restored, and is worth what it was logged at.
export async function selectTimedProjectIds(
  transaction: MoveTransaction,
  projectIds: string[]
): Promise<Set<string>> {
  const rows = await transaction
    .selectDistinct({ projectId: timeEntries.projectId })
    .from(timeEntries)
    .where(inArray(timeEntries.projectId, projectIds))

  return new Set(rows.map((row) => row.projectId))
}

async function lockRatedTasks(transaction: MoveTransaction, projectIds: string[]) {
  return transaction
    .select({
      id: tasks.id,
      projectId: tasks.projectId,
      title: tasks.title,
      hourlyRateCents: tasks.hourlyRateCents,
      deletedAt: tasks.deletedAt
    })
    .from(tasks)
    .where(and(inArray(tasks.projectId, projectIds), isNotNull(tasks.hourlyRateCents)))
    .orderBy(tasks.id)
    .for("no key update")
}

async function writeTaskRates(
  transaction: MoveTransaction,
  context: SessionAuditContext,
  projectId: string,
  taskRates: TaskRateMove[]
): Promise<void> {
  for (const { id, hourlyRateCents } of taskRates) {
    await transaction.update(tasks).set({ hourlyRateCents }).where(eq(tasks.id, id))

    await writeAuditEntry(transaction, "task.updated", {
      ...toSessionAuditEntry(context, { type: "task", id }),
      metadata: { projectId, changedFields: ["hourlyRateCents"] }
    })
  }
}

function toRefusal(amount: InconvertibleAmount, currency: string): RefusedAmountError {
  const named = { project: amount.project, currency, restore: amount.restore ?? "none" }

  switch (amount.kind) {
    case "budget":
      return new RefusedAmountError(t("projects.errors.budgetInconvertible", named))
    case "projectRate":
      return new RefusedAmountError(t("projects.errors.rateInconvertible", named))
    case "taskRate":
      return new RefusedAmountError(
        t("projects.errors.taskRateInconvertible", { ...named, task: amount.task })
      )
  }
}
