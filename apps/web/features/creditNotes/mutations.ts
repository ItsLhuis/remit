"use server"

import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm"

import { t } from "@/lib/i18n/server"

import { writeAuditEntry } from "@/lib/audit"

import { convertTypedAmount } from "@/lib/utils"

import { enqueueJob } from "@/lib/jobs"

import { database } from "@/database"
import { creditNotes, invoices, lineItems, taxRates } from "@/database/schema"

import { resettleInvoiceWrite } from "@/features/payments/server"

import { resolveRestoreBlocker } from "@/features/trash"

import { emitCreditNoteDeleted, emitCreditNoteIssued } from "./events"
import {
  claimCreditNoteNumber,
  emptyToNull,
  handleCreditNoteActionError,
  requireCreditNoteDelete,
  requireCreditNoteWrite,
  revalidateCreditNotePaths,
  toCreditNoteAuditEntry,
  ExpectedCreditNoteError,
  type CreditNoteTransaction
} from "./mutationContext"
import { createCreditNoteSchema, creditNoteIdSchema, type CreateCreditNoteValues } from "./schemas"
import {
  calculateCreditNoteLineTotals,
  calculateCreditNoteTotal,
  toCreditNoteDiscount,
  toCreditNoteDiscountColumns,
  type CreditNoteLineItemInput
} from "./services"
import { type CreditNoteMutationResult } from "./types"

type TypedCreditNoteLine = CreateCreditNoteValues["lineItems"][number]

type CreditNoteLineValues = Omit<TypedCreditNoteLine, "discountAmount"> & {
  discountAmount: number | null
}

export async function createCreditNote(input: unknown): Promise<CreditNoteMutationResult> {
  const gate = await requireCreditNoteWrite()

  if ("error" in gate) return gate

  const parsed = createCreditNoteSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const invoice = await database.query.invoices.findFirst({
      where: and(eq(invoices.id, parsed.data.invoiceId), isNull(invoices.deletedAt)),
      columns: { id: true, status: true, currency: true, projectId: true, clientId: true }
    })

    if (!invoice) throw new ExpectedCreditNoteError(t("creditNotes.errors.invoiceNotFound"))

    // A draft has never left the instance, so there is nothing to credit: the correction is to edit
    // the invoice itself, which is still editable precisely because it is a draft.
    if (invoice.status === "draft") {
      throw new ExpectedCreditNoteError(t("creditNotes.errors.invoiceNotIssued"))
    }

    const lines = parsed.data.lineItems.map((item) => toLineValues(item, invoice.currency))
    const taxPercentages = await getTaxPercentages(lines)
    const totals = calculateCreditNoteTotal(
      toLineItemInputs(lines, taxPercentages),
      invoice.currency
    )

    if (totals.totalCents <= 0) {
      throw new ExpectedCreditNoteError(t("creditNotes.errors.totalNotPositive"))
    }

    const creditNoteId = await database.transaction(async (transaction) => {
      const number = await claimCreditNoteNumber(transaction)

      const [created] = await transaction
        .insert(creditNotes)
        .values({
          invoiceId: invoice.id,
          number,
          reason: emptyToNull(parsed.data.reason),
          // Copied from the invoice rather than chosen: a credit note priced in another currency
          // could not reduce that invoice's receivable (services/effectiveReceivable.ts).
          currency: invoice.currency,
          subtotalCents: totals.subtotalCents,
          taxAmountCents: totals.taxAmountCents,
          totalCents: totals.totalCents
        })
        .returning({ id: creditNotes.id })

      if (!created) throw new Error("Credit note insert returned no row")

      await writeCreditNoteLineItems(
        transaction,
        { id: created.id, currency: invoice.currency },
        lines,
        taxPercentages
      )

      // In the same transaction as the note, so an invoice this credit covers is never observed
      // issued-but-unsettled (features/payments/services/paymentSettlement.ts).
      await resettleInvoiceWrite(transaction, invoice.id)

      await writeAuditEntry(transaction, "credit_note.created", {
        ...toCreditNoteAuditEntry(context, created.id),
        metadata: {
          invoiceId: invoice.id,
          projectId: invoice.projectId,
          clientId: invoice.clientId,
          currency: invoice.currency,
          totalCents: totals.totalCents,
          lineItemCount: lines.length
        }
      })

      return created.id
    })

    await emitCreditNoteIssued({
      creditNoteId,
      invoiceId: invoice.id,
      userId: context.userId
    })
    // Enqueued, never rendered here: the document is drawn by the headless-browser worker from the
    // block renderer, and a server action that waited on a browser would hold the
    // request open for the length of a render.
    await enqueueJob("credit_note.pdf.render", { creditNoteId })

    revalidateCreditNotePaths(invoice)

    return { data: { id: creditNoteId } }
  } catch (error) {
    return handleCreditNoteActionError(error, {
      action: "createCreditNote",
      userId: context.userId,
      fallbackMessage: t("creditNotes.errors.createFailed")
    })
  }
}

export async function restoreCreditNote(input: unknown): Promise<CreditNoteMutationResult> {
  const gate = await requireCreditNoteDelete()

  if ("error" in gate) return gate

  const parsed = creditNoteIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const [existing] = await database
      .select({
        id: creditNotes.id,
        invoiceId: creditNotes.invoiceId,
        number: creditNotes.number,
        invoiceDeletedAt: invoices.deletedAt,
        projectId: invoices.projectId,
        clientId: invoices.clientId
      })
      .from(creditNotes)
      .leftJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
      .where(and(eq(creditNotes.id, parsed.data.id), isNotNull(creditNotes.deletedAt)))

    if (!existing) throw new ExpectedCreditNoteError(t("creditNotes.errors.notFound"))

    const blocker = resolveRestoreBlocker([
      { label: t("trash.entities.invoice"), deletedAt: existing.invoiceDeletedAt }
    ])

    if (blocker) {
      throw new ExpectedCreditNoteError(t("trash.errors.restoreBlocked", { parent: blocker }))
    }

    const restored = await database.transaction(async (transaction) => {
      const [row] = await transaction
        .update(creditNotes)
        .set({ deletedAt: null })
        .where(and(eq(creditNotes.id, existing.id), isNotNull(creditNotes.deletedAt)))
        .returning({ id: creditNotes.id, invoiceId: creditNotes.invoiceId })

      if (!row) return null

      await resettleInvoiceWrite(transaction, row.invoiceId)

      await writeAuditEntry(transaction, "credit_note.restored", {
        ...toCreditNoteAuditEntry(context, row.id),
        metadata: {
          invoiceId: row.invoiceId,
          number: existing.number
        }
      })

      return row
    })

    if (!restored) throw new ExpectedCreditNoteError(t("creditNotes.errors.notFound"))

    revalidateCreditNotePaths({
      id: existing.invoiceId,
      projectId: existing.projectId,
      clientId: existing.clientId
    })

    return { data: { id: restored.id } }
  } catch (error) {
    return handleCreditNoteActionError(error, {
      action: "restoreCreditNote",
      userId: context.userId,
      creditNoteId: parsed.data.id,
      fallbackMessage: t("trash.errors.restoreFailed")
    })
  }
}

export async function softDeleteCreditNote(input: unknown): Promise<CreditNoteMutationResult> {
  const gate = await requireCreditNoteDelete()

  if ("error" in gate) return gate

  const parsed = creditNoteIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    // Withdrawing a credit note can reopen an invoice it had settled, so the settlement is re-decided
    // in the same transaction as the withdrawal.
    const deleted = await database.transaction(async (transaction) => {
      const [row] = await transaction
        .update(creditNotes)
        .set({ deletedAt: new Date() })
        .where(and(eq(creditNotes.id, parsed.data.id), isNull(creditNotes.deletedAt)))
        .returning({
          id: creditNotes.id,
          invoiceId: creditNotes.invoiceId,
          number: creditNotes.number,
          totalCents: creditNotes.totalCents,
          currency: creditNotes.currency
        })

      if (!row) return null

      await resettleInvoiceWrite(transaction, row.invoiceId)

      // The number is recorded but not released: `next_credit_note_number` never moves backwards,
      // so a deleted note's number is retired rather than handed to the next one.
      await writeAuditEntry(transaction, "credit_note.deleted", {
        ...toCreditNoteAuditEntry(context, row.id),
        metadata: {
          invoiceId: row.invoiceId,
          number: row.number,
          totalCents: row.totalCents,
          currency: row.currency,
          softDeleted: true
        }
      })

      return row
    })

    if (!deleted) throw new ExpectedCreditNoteError(t("creditNotes.errors.notFound"))

    const invoice = await database.query.invoices.findFirst({
      where: eq(invoices.id, deleted.invoiceId),
      columns: { id: true, projectId: true, clientId: true }
    })

    await emitCreditNoteDeleted({
      creditNoteId: deleted.id,
      invoiceId: deleted.invoiceId,
      userId: context.userId
    })

    revalidateCreditNotePaths(invoice ?? { id: deleted.invoiceId, projectId: null, clientId: null })

    return { data: { id: deleted.id } }
  } catch (error) {
    return handleCreditNoteActionError(error, {
      action: "softDeleteCreditNote",
      userId: context.userId,
      creditNoteId: parsed.data.id,
      fallbackMessage: t("creditNotes.errors.deleteFailed")
    })
  }
}

async function writeCreditNoteLineItems(
  transaction: CreditNoteTransaction,
  creditNote: { id: string; currency: string },
  lines: CreditNoteLineValues[],
  taxPercentages: Map<string, string>
): Promise<void> {
  const lineTotals = calculateCreditNoteLineTotals(
    toLineItemInputs(lines, taxPercentages),
    creditNote.currency
  )

  await transaction.insert(lineItems).values(
    lines.map((item, index) => ({
      // `credit_note_id` is the only parent set: `chk_line_items_parent` requires exactly one of
      // proposal / invoice / credit note, and the omitted columns default to null.
      creditNoteId: creditNote.id,
      taxRateId: item.taxRateId,
      position: index,
      description: item.description,
      unit: emptyToNull(item.unit),
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      ...toCreditNoteDiscountColumns(item),
      // The percentage is copied onto the line, never joined at read time: editing the `tax_rates`
      // row later must not move the totals of a credit note already issued.
      taxPercentageSnapshot: getTaxPercentage(item.taxRateId, taxPercentages),
      subtotalCents: lineTotals[index]?.subtotalCents ?? 0,
      taxAmountCents: lineTotals[index]?.taxAmountCents ?? 0,
      totalCents: lineTotals[index]?.totalCents ?? 0
    }))
  )
}

async function getTaxPercentages(lines: CreditNoteLineValues[]): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      lines.map((item) => item.taxRateId).filter((id): id is string => typeof id === "string")
    )
  ]

  if (ids.length === 0) return new Map()

  const rows = await database
    .select({ id: taxRates.id, percentage: taxRates.percentage })
    .from(taxRates)
    .where(and(inArray(taxRates.id, ids), isNull(taxRates.deletedAt)))

  if (rows.length !== ids.length) {
    throw new ExpectedCreditNoteError(t("creditNotes.validation.taxRateInvalid"))
  }

  return new Map(rows.map((row) => [row.id, row.percentage]))
}

// Only a fixed discount is read. An amount left behind by another kind is not on screen, so it is
// dropped here instead of being refused.
function toLineValues(item: TypedCreditNoteLine, currency: string): CreditNoteLineValues {
  const typedAmount = item.discountKind === "fixed" ? item.discountAmount : null

  return { ...item, discountAmount: convertTypedAmount(typedAmount, currency) }
}

function toLineItemInputs(
  lines: CreditNoteLineValues[],
  taxPercentages: Map<string, string>
): CreditNoteLineItemInput[] {
  return lines.map((item) => ({
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    discount: toCreditNoteDiscount(item),
    taxPercentage: getTaxPercentage(item.taxRateId, taxPercentages)
  }))
}

function getTaxPercentage(taxRateId: string | null, taxPercentages: Map<string, string>): string {
  return taxRateId === null ? "0" : (taxPercentages.get(taxRateId) ?? "0")
}
