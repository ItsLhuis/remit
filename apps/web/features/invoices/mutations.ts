"use server"

import { and, eq, inArray, isNull } from "drizzle-orm"

import { isSelectableCurrency } from "@remit/core"

import { t } from "@/lib/i18n/server"

import { writeAuditEntry, writeAuditEntryBestEffort } from "@/lib/audit"

import { convertTypedAmount } from "@/lib/utils"

import { enqueueJob } from "@/lib/jobs"
import { mintPublicToken } from "@/lib/publicToken"

import { database } from "@/database"
import { invoices, lineItems, projects, taxRates } from "@/database/schema"

import { evaluateInvoiceSettlement } from "@/features/payments"
import { recordInvoiceSettlement } from "@/features/payments/server"

import { emitInvoiceCreated, emitInvoicePaid, emitInvoiceSent, emitInvoiceUpdated } from "./events"
import {
  toInvoiceLineItemInputs,
  writeInvoiceLineItems,
  type InvoiceLineItemRow
} from "./invoiceWrites"
import {
  claimInvoiceNumber,
  emptyToNull,
  handleInvoiceActionError,
  loadInvoiceResult,
  queueInvoiceClientCopy,
  requireInvoiceLateFee,
  requireInvoiceMarkPaid,
  requireInvoiceSend,
  requireInvoiceWrite,
  revalidateInvoicePaths,
  toInvoiceAuditEntry,
  ExpectedInvoiceError
} from "./mutationContext"
import { readInvoiceCreditedCents } from "./queryFragments"
import {
  adjustInvoiceLateFeeSchema,
  createInvoiceSchema,
  invoiceIdSchema,
  updateInvoiceSchema,
  type CreateInvoiceValues,
  type UpdateInvoiceValues
} from "./schemas"
import {
  calculateInvoiceTotal,
  calculateTotalWithLateFee,
  canTransitionInvoiceStatus,
  isInvoiceEditable,
  resolveInvoiceIssueDates,
  toInvoiceDiscount,
  toInvoiceDiscountColumns
} from "./services"
import {
  type AdjustInvoiceLateFeeResult,
  type InvoiceMutationResult,
  type MarkInvoicePaidResult,
  type SendInvoiceResult
} from "./types"

type InvoiceWriteValues = CreateInvoiceValues | UpdateInvoiceValues

const AUDIT_FIELDS = [
  "currency",
  "templateId",
  "issueDate",
  "dueDate",
  "notes",
  "discountKind"
] as const

export async function createInvoice(input: unknown): Promise<InvoiceMutationResult> {
  const gate = await requireInvoiceWrite()

  if ("error" in gate) return gate

  const parsed = createInvoiceSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  if (!isSelectableCurrency(parsed.data.currency)) {
    return { error: t("errors.currencyUnavailable", { currency: parsed.data.currency }) }
  }

  const { context } = gate

  try {
    const project = await database.query.projects.findFirst({
      where: and(eq(projects.id, parsed.data.projectId), isNull(projects.deletedAt)),
      columns: { id: true, clientId: true }
    })

    if (!project) throw new ExpectedInvoiceError(t("invoices.errors.projectNotFound"))

    const { currency } = parsed.data
    const taxPercentages = await getTaxPercentages(parsed.data)
    const rows = toInvoiceLineItemRows(parsed.data, taxPercentages)
    const discount = toInvoiceDiscount(parsed.data, currency)
    const totals = calculateInvoiceTotal(toInvoiceLineItemInputs(rows), currency, discount)

    const invoiceId = await database.transaction(async (transaction) => {
      const number = await claimInvoiceNumber(transaction)

      const [created] = await transaction
        .insert(invoices)
        .values({
          projectId: project.id,
          // Denormalised from the project on purpose: `invoices.project_id` is `set null`, so an
          // invoice that outlives its project would otherwise lose every trace of who it was raised
          // for, and `chk_invoices_parent` would block the project delete outright.
          clientId: project.clientId,
          templateId: parsed.data.templateId,
          number,
          status: "draft",
          currency: parsed.data.currency,
          ...toInvoiceDiscountColumns(parsed.data, currency),
          subtotalCents: totals.subtotalCents,
          discountAmountTotalCents: totals.discountAmountTotalCents,
          taxAmountCents: totals.taxAmountCents,
          totalCents: totals.totalCents,
          issueDate: parsed.data.issueDate,
          dueDate: parsed.data.dueDate,
          notes: emptyToNull(parsed.data.notes),
          // Minted here rather than at send so `invoices.public_token` can stay NOT NULL and
          // uniquely indexed. Nothing reads it back until `issueDate` is set — see the read model in
          // queries.ts, which withholds the client path for an unissued invoice.
          publicToken: mintPublicToken()
        })
        .returning({ id: invoices.id })

      if (!created) throw new Error("Invoice insert returned no row")

      await writeInvoiceLineItems(transaction, { id: created.id, currency }, rows, discount)

      await writeAuditEntry(transaction, "invoice.created", {
        ...toInvoiceAuditEntry(context, created.id),
        metadata: {
          projectId: project.id,
          clientId: project.clientId,
          totalCents: totals.totalCents,
          lineItemCount: parsed.data.lineItems.length
        }
      })

      return created.id
    })

    await emitInvoiceCreated({
      invoiceId,
      projectId: project.id,
      clientId: project.clientId,
      userId: context.userId
    })

    revalidateInvoicePaths({ id: invoiceId, projectId: project.id, clientId: project.clientId })

    return await loadInvoiceResult(invoiceId)
  } catch (error) {
    return handleInvoiceActionError(error, {
      action: "createInvoice",
      userId: context.userId,
      fallbackMessage: t("invoices.errors.createFailed")
    })
  }
}

export async function updateInvoice(input: unknown): Promise<InvoiceMutationResult> {
  const gate = await requireInvoiceWrite()

  if ("error" in gate) return gate

  const parsed = updateInvoiceSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existing = await database.query.invoices.findFirst({
      where: and(eq(invoices.id, parsed.data.id), isNull(invoices.deletedAt))
    })

    if (!existing) throw new ExpectedInvoiceError(t("invoices.errors.notFound"))

    if (!isInvoiceEditable(existing.status)) {
      throw new ExpectedInvoiceError(t("invoices.errors.notDraft"))
    }

    if (parsed.data.currency !== existing.currency && !isSelectableCurrency(parsed.data.currency)) {
      throw new ExpectedInvoiceError(
        t("errors.currencyUnavailable", { currency: parsed.data.currency })
      )
    }

    const { currency } = parsed.data
    const taxPercentages = await getTaxPercentages(parsed.data)
    const rows = toInvoiceLineItemRows(parsed.data, taxPercentages)
    const discount = toInvoiceDiscount(parsed.data, currency)
    const totals = calculateInvoiceTotal(toInvoiceLineItemInputs(rows), currency, discount)
    const changedFields = getChangedInvoiceFields(existing, parsed.data)

    await database.transaction(async (transaction) => {
      // The status is re-checked in the WHERE rather than trusted from the read above: a concurrent
      // send between the two statements would otherwise let an issued invoice be rewritten.
      const [updated] = await transaction
        .update(invoices)
        .set({
          templateId: parsed.data.templateId,
          currency: parsed.data.currency,
          ...toInvoiceDiscountColumns(parsed.data, currency),
          subtotalCents: totals.subtotalCents,
          discountAmountTotalCents: totals.discountAmountTotalCents,
          taxAmountCents: totals.taxAmountCents,
          totalCents: totals.totalCents,
          issueDate: parsed.data.issueDate,
          dueDate: parsed.data.dueDate,
          notes: emptyToNull(parsed.data.notes)
        })
        .where(
          and(
            eq(invoices.id, parsed.data.id),
            eq(invoices.status, "draft"),
            isNull(invoices.deletedAt)
          )
        )
        .returning({ id: invoices.id })

      if (!updated) throw new ExpectedInvoiceError(t("invoices.errors.notDraft"))

      // Hard delete rather than soft: `uq_line_items_invoice_position` does not exclude soft-deleted
      // rows, so a retained row would collide with the replacement at the same position. A draft has
      // never been shown to a client, so there is no history to preserve.
      await transaction.delete(lineItems).where(eq(lineItems.invoiceId, parsed.data.id))

      await writeInvoiceLineItems(transaction, { id: parsed.data.id, currency }, rows, discount)

      await writeAuditEntry(transaction, "invoice.updated", {
        ...toInvoiceAuditEntry(context, existing.id),
        metadata: {
          projectId: existing.projectId,
          clientId: existing.clientId,
          changedFields,
          totalCents: totals.totalCents
        }
      })
    })

    await emitInvoiceUpdated({
      invoiceId: existing.id,
      userId: context.userId,
      changedFields
    })

    revalidateInvoicePaths(existing)

    return await loadInvoiceResult(existing.id)
  } catch (error) {
    return handleInvoiceActionError(error, {
      action: "updateInvoice",
      userId: context.userId,
      invoiceId: parsed.data.id,
      fallbackMessage: t("invoices.errors.updateFailed")
    })
  }
}

export async function sendInvoice(input: unknown): Promise<SendInvoiceResult> {
  const gate = await requireInvoiceSend()

  if ("error" in gate) return gate

  const parsed = invoiceIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existing = await database.query.invoices.findFirst({
      where: and(eq(invoices.id, parsed.data.id), isNull(invoices.deletedAt))
    })

    if (!existing) throw new ExpectedInvoiceError(t("invoices.errors.notFound"))

    const transition = canTransitionInvoiceStatus(existing.status, "sent")

    if (!transition.allowed) throw new ExpectedInvoiceError(t("invoices.errors.invalidTransition"))

    const lineItemCount = await countInvoiceLineItems(existing.id)

    if (lineItemCount === 0) {
      throw new ExpectedInvoiceError(t("invoices.validation.lineItemsRequired"))
    }

    // The number was claimed at creation, so nothing here can consume one. A send that fails at any
    // point below leaves the invoice a draft carrying the number it has always had, and the next
    // create still gets the next sequence — numbers are never burned by a failed send.
    const paymentTermsDays = (await getPaymentTermsDays()) ?? 0
    const { issueDate, dueDate } = resolveInvoiceIssueDates({
      now: new Date(),
      currentIssueDate: existing.issueDate,
      currentDueDate: existing.dueDate,
      paymentTermsDays
    })

    const [sent] = await database
      .update(invoices)
      .set({ status: transition.nextStatus, issueDate, dueDate })
      .where(
        and(
          eq(invoices.id, parsed.data.id),
          eq(invoices.status, "draft"),
          isNull(invoices.deletedAt)
        )
      )
      .returning({
        id: invoices.id,
        projectId: invoices.projectId,
        clientId: invoices.clientId
      })

    if (!sent) throw new ExpectedInvoiceError(t("invoices.errors.invalidTransition"))

    // Never records `publicToken`: the audit trail is readable by anyone with database access, and
    // the token is a bearer credential for the public route (`security.md`).
    await writeAuditEntryBestEffort("invoice.sent", {
      ...toInvoiceAuditEntry(context, sent.id),
      metadata: {
        projectId: sent.projectId,
        clientId: sent.clientId,
        issueDate: issueDate.toISOString(),
        dueDate: dueDate.toISOString(),
        lineItemCount
      }
    })
    await emitInvoiceSent({ invoiceId: sent.id, userId: context.userId })
    const emailed = await queueInvoiceClientCopy(sent.id)

    revalidateInvoicePaths(sent)

    return { data: { id: sent.id, emailed } }
  } catch (error) {
    return handleInvoiceActionError(error, {
      action: "sendInvoice",
      userId: context.userId,
      invoiceId: parsed.data.id,
      fallbackMessage: t("invoices.errors.sendFailed")
    })
  }
}

export async function markInvoicePaid(input: unknown): Promise<MarkInvoicePaidResult> {
  const gate = await requireInvoiceMarkPaid()

  if ("error" in gate) return gate

  const parsed = invoiceIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existing = await database.query.invoices.findFirst({
      where: and(eq(invoices.id, parsed.data.id), isNull(invoices.deletedAt)),
      columns: { id: true, status: true, projectId: true, clientId: true }
    })

    if (!existing) throw new ExpectedInvoiceError(t("invoices.errors.notFound"))

    const transition = canTransitionInvoiceStatus(existing.status, "paid")

    if (!transition.allowed) throw new ExpectedInvoiceError(t("invoices.errors.invalidTransition"))

    // `recordInvoiceSettlement` writes the invoice row: it books the outstanding balance as a
    // payment and moves `amount_paid_cents`, `status` and `paid_at` in the same transaction as that
    // payment, so this action cannot leave an aggregate that disagrees with the payments behind it.
    // It stays silent on `invoice.paid` and reports the outcome instead, which is why the emission
    // below is this action's to make. The callback writes the `invoice.paid` entry in that same
    // transaction.
    const settlement = await recordInvoiceSettlement(existing.id, context, (executor, payment) =>
      writeAuditEntry(executor, "invoice.paid", {
        ...toInvoiceAuditEntry(context, existing.id),
        metadata: {
          projectId: existing.projectId,
          clientId: existing.clientId,
          paymentId: payment.paymentId
        }
      })
    )

    if ("error" in settlement) throw new ExpectedInvoiceError(settlement.error)

    await emitInvoicePaid({ invoiceId: existing.id, userId: context.userId })

    revalidateInvoicePaths(existing)

    return { data: { id: existing.id } }
  } catch (error) {
    return handleInvoiceActionError(error, {
      action: "markInvoicePaid",
      userId: context.userId,
      invoiceId: parsed.data.id,
      fallbackMessage: t("invoices.errors.markPaidFailed")
    })
  }
}

export async function adjustInvoiceLateFee(input: unknown): Promise<AdjustInvoiceLateFeeResult> {
  const gate = await requireInvoiceLateFee()

  if ("error" in gate) return gate

  const parsed = adjustInvoiceLateFeeSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const adjusted = await database.transaction(async (transaction) => {
      // `FOR UPDATE` for the same reason `features/payments/paymentWrites.ts` takes it: this write
      // moves `total_cents`, and a payment landing between the read and the write would evaluate
      // settlement against a total that no longer exists.
      const [existing] = await transaction
        .select({
          id: invoices.id,
          status: invoices.status,
          projectId: invoices.projectId,
          clientId: invoices.clientId,
          currency: invoices.currency,
          totalCents: invoices.totalCents,
          amountPaidCents: invoices.amountPaidCents,
          lateFeeCents: invoices.lateFeeCents,
          paidAt: invoices.paidAt
        })
        .from(invoices)
        .where(and(eq(invoices.id, parsed.data.id), isNull(invoices.deletedAt)))
        .for("update")

      if (!existing) throw new ExpectedInvoiceError(t("invoices.errors.notFound"))

      if (existing.lateFeeCents === null) {
        throw new ExpectedInvoiceError(t("invoices.errors.lateFeeNotCharged"))
      }

      const feeCents = convertTypedAmount(
        parsed.data.lateFee,
        existing.currency,
        t("invoices.errors.lateFeeTooLarge")
      )
      const previousCents = Number(existing.lateFeeCents)
      const totalCents = calculateTotalWithLateFee(
        { totalCents: Number(existing.totalCents), lateFeeCents: previousCents },
        feeCents
      )

      if (totalCents === null) {
        throw new ExpectedInvoiceError(t("invoices.errors.lateFeeTooLarge"))
      }

      const amountPaidCents = Number(existing.amountPaidCents)
      const creditedCents = await readInvoiceCreditedCents(existing.id, transaction)
      const settlement = evaluateInvoiceSettlement({ amountPaidCents, totalCents, creditedCents })

      // Reducing a fee the client has already paid would leave money recorded against an invoice
      // that no longer asks for it, which `chk_invoices_amount_paid` refuses outright. Returning it
      // is a credit note or a refund, not an edit to the invoice.
      if (settlement.outcome === "overpaid") {
        throw new ExpectedInvoiceError(t("invoices.errors.lateFeeBelowPaid"))
      }

      // The settlement follows the total the same way it follows the aggregate in
      // `features/payments/paymentWrites.ts`: waiving the fee on an invoice a client has otherwise
      // paid in full settles it, and re-charging one on a settled invoice reopens it, because
      // leaving `status` where it was would make it disagree with the amounts beside it. Both
      // decisions come from `evaluateInvoiceSettlement`, so the two write paths cannot diverge.
      const settled = settlement.outcome === "settled"

      await transaction
        .update(invoices)
        .set({
          lateFeeCents: feeCents,
          totalCents,
          status: settled ? "paid" : existing.status === "paid" ? "sent" : existing.status,
          paidAt: settled ? (existing.paidAt ?? new Date()) : null,
          // The stored PDF priced the old total; it is re-rendered below (see lateFees.ts).
          pdfUploadId: null
        })
        .where(eq(invoices.id, existing.id))

      await writeAuditEntry(transaction, "invoice.late_fee.adjusted", {
        ...toInvoiceAuditEntry(context, existing.id),
        metadata: {
          projectId: existing.projectId,
          clientId: existing.clientId,
          previousCents,
          feeCents
        }
      })

      return {
        id: existing.id,
        projectId: existing.projectId,
        clientId: existing.clientId,
        lateFeeCents: feeCents
      }
    })

    await enqueueJob("invoice.pdf.render", { invoiceId: adjusted.id })

    revalidateInvoicePaths(adjusted)

    return { data: { id: adjusted.id, lateFeeCents: adjusted.lateFeeCents } }
  } catch (error) {
    return handleInvoiceActionError(error, {
      action: "adjustInvoiceLateFee",
      userId: context.userId,
      invoiceId: parsed.data.id,
      fallbackMessage: t("invoices.errors.lateFeeUpdateFailed")
    })
  }
}

function toInvoiceLineItemRows(
  values: InvoiceWriteValues,
  taxPercentages: Map<string, string>
): InvoiceLineItemRow[] {
  return values.lineItems.map((item) => ({
    taxRateId: item.taxRateId,
    description: item.description,
    unit: emptyToNull(item.unit),
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    discount: toInvoiceDiscountColumns(item, values.currency),
    taxPercentage: getTaxPercentage(item.taxRateId, taxPercentages)
  }))
}

async function getTaxPercentages(values: InvoiceWriteValues): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      values.lineItems
        .map((item) => item.taxRateId)
        .filter((id): id is string => typeof id === "string")
    )
  ]

  if (ids.length === 0) return new Map()

  const rows = await database
    .select({ id: taxRates.id, percentage: taxRates.percentage })
    .from(taxRates)
    .where(and(inArray(taxRates.id, ids), isNull(taxRates.deletedAt)))

  if (rows.length !== ids.length) {
    throw new ExpectedInvoiceError(t("invoices.validation.taxRateInvalid"))
  }

  return new Map(rows.map((row) => [row.id, row.percentage]))
}

async function getPaymentTermsDays(): Promise<number | null> {
  const row = await database.query.settings.findFirst({
    columns: { paymentTermsDays: true }
  })

  return row?.paymentTermsDays ?? null
}

async function countInvoiceLineItems(invoiceId: string): Promise<number> {
  const rows = await database
    .select({ id: lineItems.id })
    .from(lineItems)
    .where(and(eq(lineItems.invoiceId, invoiceId), isNull(lineItems.deletedAt)))

  return rows.length
}

function getTaxPercentage(taxRateId: string | null, taxPercentages: Map<string, string>): string {
  return taxRateId === null ? "0" : (taxPercentages.get(taxRateId) ?? "0")
}

function getChangedInvoiceFields(
  existing: typeof invoices.$inferSelect,
  next: InvoiceWriteValues
): string[] {
  const existingValues = {
    currency: existing.currency,
    templateId: existing.templateId,
    issueDate: existing.issueDate,
    dueDate: existing.dueDate,
    notes: existing.notes,
    discountKind: existing.discountType ?? "none"
  }

  const nextValues = {
    currency: next.currency,
    templateId: next.templateId,
    issueDate: next.issueDate,
    dueDate: next.dueDate,
    notes: emptyToNull(next.notes),
    discountKind: next.discountKind
  }

  return AUDIT_FIELDS.filter((field) => !isSameValue(existingValues[field], nextValues[field]))
}

function isSameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()

  if (a instanceof Date || b instanceof Date) return false

  return (a ?? null) === (b ?? null)
}
