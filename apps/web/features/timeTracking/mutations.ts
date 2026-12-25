"use server"

import { revalidatePath } from "next/cache"

import { and, eq, isNotNull, isNull } from "drizzle-orm"

import { t } from "@/lib/i18n/server"

import { writeAuditEntry, writeAuditEntryBestEffort } from "@/lib/audit"

import { convertTypedAmount } from "@/lib/utils"

import { database } from "@/database"
import { lockProject } from "@/database/projectLock"
import { projects, tasks, timeEntries } from "@/database/schema"

import { resolveRestoreBlocker } from "@/features/trash"

import { emitTimeLogged } from "./events"
import {
  ExpectedTimeEntryError,
  handleTimeEntryError,
  requireTimeEntryDelete,
  requireTimeEntryWrite,
  toTimeEntryAuditEntry
} from "./mutationContext"
import { getTimeEntryForEdit } from "./queries"
import {
  createManualTimeEntrySchema,
  startTimerSchema,
  timeEntryIdSchema,
  updateTimeEntrySchema,
  type CreateManualTimeEntryValues,
  type StartTimerValues,
  type UpdateTimeEntryValues
} from "./schemas"
import {
  calculateEntryAmountCents,
  computeDurationSeconds,
  resolveHourlyRate,
  SECONDS_PER_HOUR,
  type ResolvedHourlyRate
} from "./services"
import { type TimeEntryFormData } from "./types"

export type TimeEntryMutationResult = { data: { entry: TimeEntryFormData } } | { error: string }

export type TimerMutationResult = { data: { id: string } } | { error: string }

export type DeleteTimeEntryResult = { data: { id: string } } | { error: string }

type TimeEntryTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

type RateContext = {
  projectId: string
  taskId: string | null
  overrideCents: number | null
  resolved: ResolvedHourlyRate
}

const timeTrackingPath = "/time"

// A timer has no duration when it starts, so its rate is checked against a year of work, which is
// longer than anyone lets one run: a mistyped rate is refused before any time is tracked. The most
// the column holds is 68 years, but no rate above 151 million an hour could be valued for that long,
// and a real rate in a currency such as the Iranian rial can be higher.
const TIMER_CHECK_SECONDS = 365 * 24 * SECONDS_PER_HOUR

export async function startTimer(input: unknown): Promise<TimerMutationResult> {
  const gate = await requireTimeEntryWrite()

  if ("error" in gate) return gate

  const parsed = startTimerSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const running = await database.query.timeEntries.findFirst({
      where: and(
        eq(timeEntries.userId, context.userId),
        isNull(timeEntries.endedAt),
        isNull(timeEntries.deletedAt)
      ),
      columns: { id: true }
    })

    // The product rule is one running timer per user. This check is what produces a message the
    // freelancer can act on; `time_entries_running_timer_idx` is what makes the rule hold when two
    // start requests race, since both would read "none running" before either inserts.
    if (running) return { error: t("timeTracking.errors.timerAlreadyRunning") }

    const timerId = await database.transaction(async (transaction) => {
      const rate = await resolveEntryRate(transaction, parsed.data)

      refuseUnsafeAmount(TIMER_CHECK_SECONDS, rate.resolved.rateCents)

      const [created] = await transaction
        .insert(timeEntries)
        .values({
          projectId: rate.projectId,
          taskId: rate.taskId,
          userId: context.userId,
          startedAt: new Date(),
          endedAt: null,
          durationSeconds: null,
          billable: parsed.data.billable,
          hourlyRateOverrideCents: rate.overrideCents,
          hourlyRateSnapshotCents: rate.resolved.rateCents,
          description: parsed.data.description || null,
          source: "timer"
        })
        .returning({ id: timeEntries.id })

      if (!created) throw new Error("Time entry insert returned no row")

      await writeAuditEntry(transaction, "time_entry.timer_started", {
        ...toTimeEntryAuditEntry(context, created.id),
        metadata: {
          projectId: rate.projectId,
          taskId: rate.taskId,
          rateSource: rate.resolved.source
        }
      })

      return created.id
    })

    revalidatePath(timeTrackingPath)

    return { data: { id: timerId } }
  } catch (error) {
    return handleTimeEntryError(error, {
      action: "startTimer",
      userId: context.userId,
      fallbackMessage: t("timeTracking.errors.updateFailed")
    })
  }
}

export async function stopTimer(input: unknown): Promise<TimerMutationResult> {
  const gate = await requireTimeEntryWrite()

  if ("error" in gate) return gate

  const parsed = timeEntryIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const running = await database.query.timeEntries.findFirst({
      where: and(
        eq(timeEntries.id, parsed.data.id),
        eq(timeEntries.userId, context.userId),
        isNull(timeEntries.endedAt),
        isNull(timeEntries.deletedAt)
      )
    })

    if (!running) throw new ExpectedTimeEntryError(t("timeTracking.errors.timerNotRunning"))

    const endedAt = new Date()
    const durationSeconds = computeDurationSeconds(running.startedAt, endedAt)

    if (durationSeconds === null) {
      throw new ExpectedTimeEntryError(t("timeTracking.errors.endBeforeStart"))
    }

    // Only a timer older than the year `startTimer` checks can be refused here. It keeps running,
    // and `updateTimeEntry` does not take a running entry, so the way out is to delete it and log
    // the time by hand, at a lower rate or in parts, because the same span at the same rate is
    // refused again.
    refuseUnsafeAmount(durationSeconds, running.hourlyRateSnapshotCents)

    const [stopped] = await database
      .update(timeEntries)
      .set({ endedAt, durationSeconds })
      .where(
        and(
          eq(timeEntries.id, running.id),
          isNull(timeEntries.endedAt),
          isNull(timeEntries.deletedAt)
        )
      )
      .returning({ id: timeEntries.id })

    if (!stopped) throw new ExpectedTimeEntryError(t("timeTracking.errors.timerNotRunning"))

    await writeAuditEntryBestEffort("time_entry.timer_stopped", {
      ...toTimeEntryAuditEntry(context, stopped.id),
      metadata: {
        projectId: running.projectId,
        durationSeconds
      }
    })
    await emitTimeLogged({
      timeEntryId: stopped.id,
      projectId: running.projectId,
      taskId: running.taskId,
      userId: context.userId,
      durationSeconds,
      billable: running.billable
    })

    revalidatePath(timeTrackingPath)

    return { data: { id: stopped.id } }
  } catch (error) {
    return handleTimeEntryError(error, {
      action: "stopTimer",
      userId: context.userId,
      timeEntryId: parsed.data.id,
      fallbackMessage: t("timeTracking.errors.updateFailed"),
      tooLargeMessage: t("timeTracking.errors.timerTooLarge")
    })
  }
}

export async function createManualTimeEntry(input: unknown): Promise<TimeEntryMutationResult> {
  const gate = await requireTimeEntryWrite()

  if ("error" in gate) return gate

  const parsed = createManualTimeEntrySchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const durationSeconds = requireDurationSeconds(parsed.data.startedAt, parsed.data.endedAt)

    const created = await database.transaction(async (transaction) => {
      const rate = await resolveEntryRate(transaction, parsed.data)

      refuseUnsafeAmount(durationSeconds, rate.resolved.rateCents)

      const [inserted] = await transaction
        .insert(timeEntries)
        .values({
          projectId: rate.projectId,
          taskId: rate.taskId,
          userId: context.userId,
          startedAt: parsed.data.startedAt,
          endedAt: parsed.data.endedAt,
          durationSeconds,
          billable: parsed.data.billable,
          hourlyRateOverrideCents: rate.overrideCents,
          hourlyRateSnapshotCents: rate.resolved.rateCents,
          description: parsed.data.description || null,
          source: "manual"
        })
        .returning({
          id: timeEntries.id,
          projectId: timeEntries.projectId,
          taskId: timeEntries.taskId
        })

      if (!inserted) throw new Error("Time entry insert returned no row")

      await writeAuditEntry(transaction, "time_entry.created", {
        ...toTimeEntryAuditEntry(context, inserted.id),
        metadata: {
          projectId: inserted.projectId,
          taskId: inserted.taskId,
          durationSeconds,
          rateSource: rate.resolved.source
        }
      })

      return inserted
    })

    await emitTimeLogged({
      timeEntryId: created.id,
      projectId: created.projectId,
      taskId: created.taskId,
      userId: context.userId,
      durationSeconds,
      billable: parsed.data.billable
    })

    revalidatePath(timeTrackingPath)

    return await loadTimeEntryResult(created.id)
  } catch (error) {
    return handleTimeEntryError(error, {
      action: "createManualTimeEntry",
      userId: context.userId,
      fallbackMessage: t("timeTracking.errors.updateFailed")
    })
  }
}

export async function updateTimeEntry(input: unknown): Promise<TimeEntryMutationResult> {
  const gate = await requireTimeEntryWrite()

  if ("error" in gate) return gate

  const parsed = updateTimeEntrySchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existing = requireEditableEntry(
      await database.query.timeEntries.findFirst({
        where: and(eq(timeEntries.id, parsed.data.id), isNull(timeEntries.deletedAt)),
        columns: { id: true, invoicedInId: true, endedAt: true }
      })
    )

    const durationSeconds = requireDurationSeconds(parsed.data.startedAt, parsed.data.endedAt)

    await database.transaction(async (transaction) => {
      const rate = await resolveEntryRate(transaction, parsed.data)

      // Again, on the entry as it is once nothing else can change it: it may have been billed or
      // deleted since the read above, which nothing held.
      requireEditableEntry(await lockTimeEntry(transaction, existing.id))

      refuseUnsafeAmount(durationSeconds, rate.resolved.rateCents)

      const [updated] = await transaction
        .update(timeEntries)
        .set({
          projectId: rate.projectId,
          taskId: rate.taskId,
          startedAt: parsed.data.startedAt,
          endedAt: parsed.data.endedAt,
          durationSeconds,
          billable: parsed.data.billable,
          hourlyRateOverrideCents: rate.overrideCents,
          hourlyRateSnapshotCents: rate.resolved.rateCents,
          description: parsed.data.description || null
        })
        .where(and(eq(timeEntries.id, existing.id), isNull(timeEntries.deletedAt)))
        .returning({ id: timeEntries.id })

      if (!updated) throw new ExpectedTimeEntryError(t("timeTracking.errors.notFound"))

      await writeAuditEntry(transaction, "time_entry.updated", {
        ...toTimeEntryAuditEntry(context, updated.id),
        metadata: {
          projectId: rate.projectId,
          taskId: rate.taskId,
          durationSeconds,
          rateSource: rate.resolved.source
        }
      })
    })

    revalidatePath(timeTrackingPath)

    return await loadTimeEntryResult(existing.id)
  } catch (error) {
    return handleTimeEntryError(error, {
      action: "updateTimeEntry",
      userId: context.userId,
      timeEntryId: parsed.data.id,
      fallbackMessage: t("timeTracking.errors.updateFailed")
    })
  }
}

export async function restoreTimeEntry(input: unknown): Promise<DeleteTimeEntryResult> {
  const gate = await requireTimeEntryDelete()

  if ("error" in gate) return gate

  const parsed = timeEntryIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [existing] = await database
      .select({
        id: timeEntries.id,
        projectId: timeEntries.projectId,
        projectDeletedAt: projects.deletedAt,
        taskDeletedAt: tasks.deletedAt
      })
      .from(timeEntries)
      .leftJoin(projects, eq(projects.id, timeEntries.projectId))
      .leftJoin(tasks, eq(tasks.id, timeEntries.taskId))
      .where(and(eq(timeEntries.id, parsed.data.id), isNotNull(timeEntries.deletedAt)))

    if (!existing) throw new ExpectedTimeEntryError(t("timeTracking.errors.notFound"))

    const blocker = resolveRestoreBlocker([
      { label: t("trash.entities.project"), deletedAt: existing.projectDeletedAt },
      { label: t("trash.entities.task"), deletedAt: existing.taskDeletedAt }
    ])

    if (blocker) {
      throw new ExpectedTimeEntryError(t("trash.errors.restoreBlocked", { parent: blocker }))
    }

    const [restored] = await database
      .update(timeEntries)
      .set({ deletedAt: null })
      .where(and(eq(timeEntries.id, existing.id), isNotNull(timeEntries.deletedAt)))
      .returning({ id: timeEntries.id })

    if (!restored) throw new ExpectedTimeEntryError(t("timeTracking.errors.notFound"))

    await writeAuditEntryBestEffort("time_entry.restored", {
      ...toTimeEntryAuditEntry(context, restored.id),
      metadata: {
        projectId: existing.projectId
      }
    })

    revalidatePath(timeTrackingPath)

    return { data: { id: restored.id } }
  } catch (error) {
    return handleTimeEntryError(error, {
      action: "restoreTimeEntry",
      userId: context.userId,
      timeEntryId: parsed.data.id,
      fallbackMessage: t("trash.errors.restoreFailed")
    })
  }
}

export async function softDeleteTimeEntry(input: unknown): Promise<DeleteTimeEntryResult> {
  const gate = await requireTimeEntryDelete()

  if ("error" in gate) return gate

  const parsed = timeEntryIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    await database.transaction(async (transaction) => {
      const existing = requireUninvoicedEntry(await lockTimeEntry(transaction, parsed.data.id))

      await transaction
        .update(timeEntries)
        .set({ deletedAt: new Date() })
        .where(eq(timeEntries.id, existing.id))

      await writeAuditEntry(transaction, "time_entry.deleted", {
        ...toTimeEntryAuditEntry(context, existing.id),
        metadata: {
          projectId: existing.projectId,
          softDeleted: true
        }
      })
    })

    revalidatePath(timeTrackingPath)

    return { data: { id: parsed.data.id } }
  } catch (error) {
    return handleTimeEntryError(error, {
      action: "softDeleteTimeEntry",
      userId: context.userId,
      timeEntryId: parsed.data.id,
      fallbackMessage: t("timeTracking.errors.deleteFailed")
    })
  }
}

type RateInput = Pick<
  StartTimerValues | CreateManualTimeEntryValues | UpdateTimeEntryValues,
  "projectId" | "taskId" | "hourlyRate"
>

// Reads all four rungs below the entry and hands them to the pure service, which owns the
// precedence. The rate this returns is snapshotted onto the row, so a later change to a project or
// client rate leaves logged work priced as it was agreed when it was logged. Only an edit of the
// entry comes here again, and prices it at the rates of that moment. It runs in the transaction
// that writes that row, because its locks hold the rates still only until the transaction ends.
async function resolveEntryRate(
  transaction: TimeEntryTransaction,
  values: RateInput
): Promise<RateContext> {
  const locked = await lockProject(transaction, values.projectId)

  if (locked.status === "moved") {
    throw new ExpectedTimeEntryError(t("projects.errors.clientJustChanged"))
  }

  if (locked.status === "notFound" || locked.project.deletedAt) {
    throw new ExpectedTimeEntryError(t("timeTracking.errors.projectNotFound"))
  }

  const { project, client, settings } = locked

  const task = values.taskId
    ? await transaction.query.tasks.findFirst({
        where: and(eq(tasks.id, values.taskId), isNull(tasks.deletedAt)),
        columns: { id: true, projectId: true, hourlyRateCents: true }
      })
    : null

  if (values.taskId && !task)
    throw new ExpectedTimeEntryError(t("timeTracking.errors.taskNotFound"))

  if (task && task.projectId !== project.id) {
    throw new ExpectedTimeEntryError(t("timeTracking.errors.taskProjectMismatch"))
  }

  const overrideCents = convertTypedAmount(values.hourlyRate, project.currency)

  const resolved = resolveHourlyRate({
    currency: project.currency,
    entry: { hourlyRateOverrideCents: overrideCents },
    task: task ? { hourlyRateCents: task.hourlyRateCents } : null,
    project,
    client,
    settings
  })

  if (resolved.outcome === "inconvertible") {
    throw new ExpectedTimeEntryError(
      t("timeTracking.errors.inheritedRateInconvertible", { currency: project.currency })
    )
  }

  return { projectId: project.id, taskId: task?.id ?? null, overrideCents, resolved }
}

// Taken after the locks of `resolveEntryRate` when a write needs both, as `database/projectLock.ts`
// states. `features/invoices/billing.ts` and `features/recurringInvoices/jobs.ts` hold the entries
// they bill in the same way, so whoever comes second sees what the first one did.
async function lockTimeEntry(transaction: TimeEntryTransaction, id: string) {
  const [entry] = await transaction
    .select({
      id: timeEntries.id,
      projectId: timeEntries.projectId,
      invoicedInId: timeEntries.invoicedInId,
      endedAt: timeEntries.endedAt
    })
    .from(timeEntries)
    .where(and(eq(timeEntries.id, id), isNull(timeEntries.deletedAt)))
    .for("update")

  return entry
}

// An invoiced entry is frozen: its hours and rate are what an invoice line was built from, so
// changing it would leave the invoice with work that no entry holds.
function requireUninvoicedEntry<Entry extends { invoicedInId: string | null }>(
  entry: Entry | undefined
): Entry {
  if (!entry) throw new ExpectedTimeEntryError(t("timeTracking.errors.notFound"))

  if (entry.invoicedInId) {
    throw new ExpectedTimeEntryError(t("timeTracking.errors.alreadyInvoiced"))
  }

  return entry
}

function requireEditableEntry<Entry extends { invoicedInId: string | null; endedAt: Date | null }>(
  entry: Entry | undefined
): Entry {
  const uninvoiced = requireUninvoicedEntry(entry)

  if (!uninvoiced.endedAt) throw new ExpectedTimeEntryError(t("timeTracking.errors.timerRunning"))

  return uninvoiced
}

function requireDurationSeconds(startedAt: Date, endedAt: Date): number {
  const durationSeconds = computeDurationSeconds(startedAt, endedAt)

  if (durationSeconds === null) {
    throw new ExpectedTimeEntryError(t("timeTracking.errors.endBeforeStart"))
  }

  return durationSeconds
}

// Throws the `UnsafeAmountError` that `handleTimeEntryError` answers. Every list, total and report
// values an entry again when it reads it, billable or not, so one too large to hold would fail each
// page it is on.
function refuseUnsafeAmount(durationSeconds: number, hourlyRateCents: number): void {
  calculateEntryAmountCents(durationSeconds, hourlyRateCents)
}

async function loadTimeEntryResult(timeEntryId: string): Promise<TimeEntryMutationResult> {
  const entry = await getTimeEntryForEdit({ id: timeEntryId })

  if (!entry) throw new ExpectedTimeEntryError(t("timeTracking.errors.notFound"))

  return { data: { entry } }
}
