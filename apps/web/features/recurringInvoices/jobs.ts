import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm"

import { formatHundredthHours, toMajorUnits } from "@remit/core"

import { t } from "@/lib/i18n/server"

import { jobAuditActor, writeAuditEntryBestEffort } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { enqueueJob, registerJobHandler } from "@/lib/jobs"

import { database } from "@/database"
import { recurringInvoices, timeEntries } from "@/database/schema"

// Imported from `systemWrites` rather than the invoices server barrel on purpose: that barrel
// re-exports the feature's server actions, which drag `next/headers` into the worker bundle where it
// cannot resolve (see the boundary rule in eslint.config.mjs).
import {
  lockForBilling,
  writeSystemInvoice,
  type InvoiceLineItemRow
} from "@/features/invoices/systemWrites"

import { emitRecurringInvoiceGenerated, emitRetainerPoolExhausted } from "./events"
import { listDueRecurringInvoices } from "./queries"
import { recurringInvoiceBlueprintSchema, type RecurringInvoiceBlueprintLine } from "./schemas"
import {
  calculateRetainerUsage,
  computeNextRunDate,
  shouldGenerateInvoice,
  toRetainerTerms,
  type RetainerUsage
} from "./services"

registerJobHandler("recurring.schedule.sweep", runScheduleSweep)
registerJobHandler("recurring.invoice.generate", generateRecurringInvoice)

// Selection only: one job per due schedule, so a schedule whose generation fails retries on its own
// rather than taking the rest of the sweep down with it. The job id is keyed on the occurrence the
// sweep saw, which collapses a sweep repeated inside one period onto the generation already queued.
async function runScheduleSweep(): Promise<void> {
  const due = await listDueRecurringInvoices(new Date())

  for (const schedule of due) {
    const occurrenceKey = schedule.nextRunAt.toISOString().slice(0, 10)

    await enqueueJob(
      "recurring.invoice.generate",
      { recurringInvoiceId: schedule.id, occurrenceKey },
      { jobId: `recurring.invoice.generate.${schedule.id}.${occurrenceKey}` }
    )
  }
}

type GenerationOutcome = {
  invoiceId: string
  invoiceNumber: string
  totalCents: number
  currency: string
  occurrence: number
  clientId: string
  projectId: string | null
  retainer: RetainerUsage | null
  // Whether this schedule delivers to the client itself. A manual schedule generates a draft the
  // freelancer reviews first, so the generated-invoice mail is owed only by an auto-sending one.
  autoSend: boolean
}

// The money-affecting half, and the one place the exactly-once guarantee lives.
//
// Idempotency is `next_run_at` itself, not the job id: the whole run happens inside one transaction
// that locks the schedule row, re-derives due-ness from it, and advances the counters alongside the
// invoice insert. A retry after a crash re-reads a row whose `next_run_at` has already moved past
// this occurrence, `shouldGenerateInvoice` answers "not due", and nothing is written. A BullMQ job id
// would not survive the job being removed on completion; a database column does.
async function generateRecurringInvoice(payload: {
  recurringInvoiceId: string
  occurrenceKey: string
}): Promise<void> {
  const now = new Date()

  const outcome = await database.transaction(async (transaction) => {
    const [named] = await transaction
      .select({ clientId: recurringInvoices.clientId })
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, payload.recurringInvoiceId))

    if (!named) return null

    // Before the schedule, because an erasure or a purge holds the client before it deletes the
    // schedules of that client.
    await lockForBilling(transaction, named.clientId)

    // `FOR UPDATE` rather than an optimistic re-read: two workers handed the same occurrence would
    // otherwise both pass the due-ness check before either advanced the row.
    const [schedule] = await transaction
      .select()
      .from(recurringInvoices)
      .where(
        and(
          eq(recurringInvoices.id, payload.recurringInvoiceId),
          isNull(recurringInvoices.deletedAt)
        )
      )
      .limit(1)
      .for("update")

    if (!schedule) return null

    if (schedule.clientId !== named.clientId) {
      throw new Error("The schedule moved to another client while its invoice was being generated")
    }

    const decision = shouldGenerateInvoice(schedule, now)

    if (decision.action === "skip") return null

    if (decision.action === "complete") {
      await transaction
        .update(recurringInvoices)
        .set({ status: "completed", updatedAt: now })
        .where(eq(recurringInvoices.id, schedule.id))

      return null
    }

    const blueprint = recurringInvoiceBlueprintSchema.safeParse(schedule.lineItemsBlueprint)

    // A schedule with nothing to bill is a configuration mistake, not a transient failure. Returning
    // rather than throwing keeps it out of the retry loop; the run is logged and `next_run_at` is
    // left untouched so fixing the blueprint makes the next sweep pick it up.
    if (!blueprint.success || blueprint.data.length === 0) {
      logger.error(
        { action: "generateRecurringInvoice", recurringInvoiceId: schedule.id },
        "Recurring invoice skipped: blueprint is empty or invalid"
      )

      return null
    }

    const retainer = await lockRetainerTime(transaction, schedule)
    const lineItems = [
      ...blueprint.data.map(toInvoiceLineItemRow),
      ...toOverageLineItems(retainer?.usage ?? null, schedule)
    ]

    const invoice = await writeSystemInvoice({
      transaction,
      clientId: schedule.clientId,
      projectId: schedule.projectId,
      templateId: schedule.templateId,
      recurringInvoiceId: schedule.id,
      currency: schedule.currency,
      status: schedule.autoSend ? "sent" : "draft",
      notes: schedule.notes,
      lineItems,
      now
    })

    const occurrence = schedule.occurrencesGenerated + 1
    const nextRunAt = computeNextRunDate({
      cadence: schedule.cadence,
      cadenceDay: schedule.cadenceDay,
      lastRunAt: schedule.nextRunAt
    })

    // The end condition is re-evaluated against the state this run produces, so the schedule that
    // just generated its final occurrence closes here rather than surviving until the next sweep
    // notices.
    const after = shouldGenerateInvoice(
      { ...schedule, nextRunAt, occurrencesGenerated: occurrence },
      nextRunAt
    )

    await transaction
      .update(recurringInvoices)
      .set({
        lastRunAt: schedule.nextRunAt,
        nextRunAt,
        occurrencesGenerated: occurrence,
        status: after.action === "complete" ? "completed" : schedule.status,
        updatedAt: now
      })
      .where(eq(recurringInvoices.id, schedule.id))

    // Billed hours are stamped inside the same transaction as the invoice that bills them, so a
    // rollback cannot leave time entries marked for an invoice that does not exist.
    if (retainer && retainer.timeEntryIds.length > 0) {
      await transaction
        .update(timeEntries)
        .set({ invoicedInId: invoice.id })
        .where(inArray(timeEntries.id, retainer.timeEntryIds))
    }

    return {
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      totalCents: invoice.totalCents,
      currency: schedule.currency,
      occurrence,
      clientId: schedule.clientId,
      projectId: schedule.projectId,
      retainer: retainer?.usage ?? null,
      autoSend: schedule.autoSend
    } satisfies GenerationOutcome
  })

  if (!outcome) return

  await announceGeneration(payload.recurringInvoiceId, outcome)
}

// Audit, events and the PDF enqueue all happen after the transaction commits. Emitting inside it
// would let a subscriber read an invoice that a later rollback erased, and `emit` deliberately does
// not catch, so a throwing handler would take the write down with it.
async function announceGeneration(
  recurringInvoiceId: string,
  outcome: GenerationOutcome
): Promise<void> {
  await writeAuditEntryBestEffort("recurring_invoice.generated", {
    actor: jobAuditActor("recurring.invoice.generate"),
    target: { type: "recurring_invoice", id: recurringInvoiceId },
    metadata: {
      invoiceId: outcome.invoiceId,
      invoiceNumber: outcome.invoiceNumber,
      totalCents: outcome.totalCents,
      currency: outcome.currency,
      occurrence: outcome.occurrence
    }
  })

  await emitRecurringInvoiceGenerated({
    recurringInvoiceId,
    invoiceId: outcome.invoiceId,
    clientId: outcome.clientId,
    projectId: outcome.projectId,
    occurrence: outcome.occurrence
  })

  // Emitted on every run whose pool is used up, not only the first ever. The hours billed by a run
  // are stamped `invoiced_in_id` inside its transaction, so consumption restarts from zero each
  // period — exhaustion is a fact about this occurrence, not a latch that stays set.
  if (outcome.retainer?.exhausted) {
    await emitRetainerPoolExhausted({
      recurringInvoiceId,
      clientId: outcome.clientId,
      includedHours: outcome.retainer.includedHours,
      consumedHours: outcome.retainer.consumedHours
    })
  }

  // Only an auto-sent schedule mails its client: a generated draft is the freelancer's to review
  // first, so it is rendered but not delivered.
  await enqueueJob("invoice.pdf.render", {
    invoiceId: outcome.invoiceId,
    ...(outcome.autoSend ? { email: "recurring_generated" as const } : {})
  })
}

type GenerationTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

type RetainerTime = { usage: RetainerUsage; timeEntryIds: string[] }

// Consumption is every unbilled billable entry on the schedule's project, not entries inside the
// occurrence window: "unbilled" is what `invoiced_in_id IS NULL` already means, and a window would
// silently drop hours logged late for a period that has closed. A timer that is still running has
// no hours yet, so it is left for the next run.
//
// The entries, locked after what `lockForBilling` holds, stay so until the run commits, and the run
// stamps exactly these. An entry that is edited, deleted or logged in between is therefore never
// stamped for hours that the invoice does not hold.
//
// A retainer configured on a schedule with no project has no source of hours at all, so the pool
// reads as untouched. That is a configuration mistake the UI should prevent rather than something
// this job can repair.
async function lockRetainerTime(
  transaction: GenerationTransaction,
  schedule: typeof recurringInvoices.$inferSelect
): Promise<RetainerTime | null> {
  const terms = toRetainerTerms(schedule)

  if (!terms) return null

  if (!schedule.projectId) return { usage: calculateRetainerUsage(terms, 0), timeEntryIds: [] }

  const entries = await transaction
    .select({ id: timeEntries.id, durationSeconds: timeEntries.durationSeconds })
    .from(timeEntries)
    .where(
      and(
        eq(timeEntries.projectId, schedule.projectId),
        eq(timeEntries.billable, true),
        isNull(timeEntries.invoicedInId),
        isNotNull(timeEntries.endedAt),
        isNull(timeEntries.deletedAt)
      )
    )
    .orderBy(timeEntries.id)
    .for("update")

  const seconds = entries.reduce((total, entry) => total + (entry.durationSeconds ?? 0), 0)

  return {
    usage: calculateRetainerUsage(terms, seconds),
    timeEntryIds: entries.map((entry) => entry.id)
  }
}

// Only the hours beyond the pool are billed, as one line. The hours inside it were paid for by the
// retainer fee that the blueprint already carries, so adding them again would double-charge.
// Overage too short for the quantity to show adds no line, because `chk_line_items_quantity` refuses
// a quantity of zero.
function toOverageLineItems(
  retainer: RetainerUsage | null,
  { overageRateCents, currency }: typeof recurringInvoices.$inferSelect
): InvoiceLineItemRow[] {
  if (!retainer || retainer.overageHundredthHours === 0 || overageRateCents === null) return []

  return [
    {
      taxRateId: null,
      description: t("recurringInvoices.overage.lineDescription", {
        includedHours: retainer.includedHours
      }),
      unit: t("recurringInvoices.overage.lineUnit"),
      quantity: formatHundredthHours(retainer.overageHundredthHours),
      unitPrice: toMajorUnits(overageRateCents, currency),
      discount: { discountType: null, discountPercentage: null, discountAmountCents: null },
      taxPercentage: "0"
    }
  ]
}

function toInvoiceLineItemRow({
  discountType,
  discountPercentage,
  discountAmountCents,
  ...line
}: RecurringInvoiceBlueprintLine): InvoiceLineItemRow {
  return { ...line, discount: { discountType, discountPercentage, discountAmountCents } }
}
