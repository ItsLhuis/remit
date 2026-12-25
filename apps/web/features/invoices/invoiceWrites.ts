import { and, asc, eq, isNull, sql } from "drizzle-orm"

import { t } from "@/lib/i18n/server"

import { type database } from "@/database"
import { lockClientsAndProjects } from "@/database/projectLock"
import { lineItems, settings } from "@/database/schema"

import {
  calculateInvoiceLineTotals,
  calculateInvoiceTotal,
  generateInvoiceNumber,
  toInvoiceColumnDiscount,
  type InvoiceDiscount,
  type InvoiceDiscountColumns,
  type InvoiceLineItemInput,
  type InvoiceTotals
} from "./services"

// The parts of the invoice write path that carry no request context, split out of mutationContext.ts
// so a background worker can reach them: that module imports `next/cache` and `next/headers` at the
// top level, and a standalone worker process has neither. Everything session-bound stays there.
//
// `mutationContext.ts` re-exports the three shared declarations below, so no action call site had to
// change when they moved.
export type InvoiceTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

// A failure the user is meant to read: thrown to unwind whatever the action was midway through and
// caught by handleInvoiceActionError, which passes the message straight back rather than logging it
// as an incident.
export class ExpectedInvoiceError extends Error {}

// One line as it is written, with every value already resolved: the tax percentage looked up or
// snapshotted, the discount already in column shape, the quantity, the unit price and the
// percentages the decimal text of their `numeric` columns. Callers differ in where those come from —
// a form, a proposal snapshot, a recurring blueprint — and agreeing on this shape is what stops the
// insert below from being written a third time.
export type InvoiceLineItemRow = {
  taxRateId: string | null
  description: string
  unit: string | null
  quantity: string
  unitPrice: string
  discount: InvoiceDiscountColumns
  taxPercentage: string
  // Per-line provenance, written only by a caller that can name a single source row. It is not a
  // mirror of `time_entries.invoiced_in_id` / `expenses.invoiced_in_id` and neither may be derived
  // from the other — see ARCHITECTURE.md, "Data model principles", and
  // services/billableConversion.ts's toTimeLineDraft.
  sourceTimeEntryId?: string | null
  sourceExpenseId?: string | null
}

type PricedInvoice = {
  id: string
  currency: string
}

// Shared by every write, so the totals of an invoice and those of its lines are computed from the
// same values.
export function toInvoiceLineItemInputs(
  rows: Array<Pick<InvoiceLineItemRow, "quantity" | "unitPrice" | "discount" | "taxPercentage">>
): InvoiceLineItemInput[] {
  return rows.map((row) => ({
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    discount: toInvoiceColumnDiscount(row.discount),
    taxPercentage: row.taxPercentage
  }))
}

// A single atomic increment rather than read-then-write: two concurrent creates that both read the
// same `next_invoice_number` would mint the same number and one would fail the unique index on
// `invoices.number`. The returned value is the counter *after* the bump, so the number this call
// owns is one below it. Running inside the caller's transaction is what makes a failed create give
// the number back instead of burning it.
export async function claimInvoiceNumber(transaction: InvoiceTransaction): Promise<string> {
  const [row] = await transaction
    .update(settings)
    .set({ nextInvoiceNumber: sql`${settings.nextInvoiceNumber} + 1` })
    .returning({
      nextNumber: settings.nextInvoiceNumber,
      prefix: settings.invoicePrefix,
      paddingWidth: settings.numberPaddingWidth
    })

  if (!row) throw new ExpectedInvoiceError(t("invoices.errors.updateFailed"))

  return generateInvoiceNumber({
    prefix: row.prefix,
    paddingWidth: row.paddingWidth,
    nextSequence: row.nextNumber - 1
  })
}

// For a write that bills time, before it locks the entries that it prices. Whoever edits an entry
// holds the settings, the client and the project first (`database/projectLock.ts`), and an invoice
// needs all three: `claimInvoiceNumber` writes the settings, and the foreign keys hold the others.
// Taken after the entries, each could wait for an edit that waits for the entry.
export async function lockForBilling(
  transaction: InvoiceTransaction,
  clientId: string
): Promise<void> {
  await transaction.select({ id: settings.id }).from(settings).for("update")

  await lockClientsAndProjects(transaction, { clientIds: [clientId] }, "share")
}

// The percentage is copied onto the line, never joined at read time: editing the `tax_rates` row
// later must not move the totals of an invoice the client has already seen.
export async function writeInvoiceLineItems(
  transaction: InvoiceTransaction,
  invoice: PricedInvoice,
  rows: InvoiceLineItemRow[],
  invoiceDiscount: InvoiceDiscount | null
): Promise<void> {
  const lineTotals = calculateInvoiceLineTotals(
    toInvoiceLineItemInputs(rows),
    invoice.currency,
    invoiceDiscount
  )

  const values = rows.map((row, index) => ({
    invoiceId: invoice.id,
    taxRateId: row.taxRateId,
    position: index,
    description: row.description,
    unit: row.unit,
    quantity: row.quantity,
    unitPrice: row.unitPrice,
    ...row.discount,
    taxPercentageSnapshot: row.taxPercentage,
    subtotalCents: lineTotals[index]?.subtotalCents ?? 0,
    taxAmountCents: lineTotals[index]?.taxAmountCents ?? 0,
    totalCents: lineTotals[index]?.totalCents ?? 0,
    sourceTimeEntryId: row.sourceTimeEntryId ?? null,
    sourceExpenseId: row.sourceExpenseId ?? null
  }))

  for (const batch of chunkLines(values)) {
    await transaction.insert(lineItems).values(batch)
  }
}

// Appending to a draft is not "insert some more rows": a document-level discount is shared across
// every line by calculateInvoiceTotal's largest-remainder allocation, so adding a line moves the
// share — and therefore the taxable base and the tax — of every line already there. The existing
// lines are re-derived from their own stored quantity, unit price, discount and tax snapshot, never
// re-read from a tax rate or a source row, so this recomputation redistributes the discount without
// re-pricing anything.
//
// Positions continue after the highest one present rather than being renumbered from zero:
// `uq_line_items_invoice_position` is a unique partial index on `(invoice_id, position)`, and
// renumbering would collide with the rows it is about to replace.
export async function appendInvoiceLineItems(
  transaction: InvoiceTransaction,
  invoice: PricedInvoice,
  rows: InvoiceLineItemRow[],
  invoiceDiscount: InvoiceDiscount | null
): Promise<InvoiceTotals> {
  const existing = await transaction
    .select({
      id: lineItems.id,
      position: lineItems.position,
      quantity: lineItems.quantity,
      unitPrice: lineItems.unitPrice,
      discountType: lineItems.discountType,
      discountPercentage: lineItems.discountPercentage,
      discountAmountCents: lineItems.discountAmountCents,
      taxPercentageSnapshot: lineItems.taxPercentageSnapshot
    })
    .from(lineItems)
    .where(and(eq(lineItems.invoiceId, invoice.id), isNull(lineItems.deletedAt)))
    .orderBy(asc(lineItems.position))

  const nextPosition = existing.reduce((highest, line) => Math.max(highest, line.position + 1), 0)

  const inserted: Array<{ id: string; position: number }> = []

  for (const batch of chunkLines(rows.map((row, index) => ({ row, index })))) {
    inserted.push(
      ...(await transaction
        .insert(lineItems)
        .values(
          batch.map(({ row, index }) => ({
            invoiceId: invoice.id,
            taxRateId: row.taxRateId,
            position: nextPosition + index,
            description: row.description,
            unit: row.unit,
            quantity: row.quantity,
            unitPrice: row.unitPrice,
            ...row.discount,
            taxPercentageSnapshot: row.taxPercentage,
            sourceTimeEntryId: row.sourceTimeEntryId ?? null,
            sourceExpenseId: row.sourceExpenseId ?? null
          }))
        )
        .returning({ id: lineItems.id, position: lineItems.position }))
    )
  }

  const allInputs = toInvoiceLineItemInputs([
    ...existing.map((line) => ({
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discount: {
        discountType: line.discountType,
        discountPercentage: line.discountPercentage,
        discountAmountCents: line.discountAmountCents
      },
      taxPercentage: line.taxPercentageSnapshot
    })),
    ...rows
  ])

  const lineTotals = calculateInvoiceLineTotals(allInputs, invoice.currency, invoiceDiscount)

  // Ordered by position, never by the order `returning` handed the rows back: `allInputs` is the
  // existing lines in position order followed by the new ones in the order they were given
  // positions, and pairing a computed total with the wrong line would move money on both.
  const ids = [
    ...existing.map((line) => line.id),
    ...[...inserted].sort((a, b) => a.position - b.position).map((line) => line.id)
  ]

  // One UPDATE rather than one statement per line: every line's totals move when a document discount
  // is redistributed, and n round trips inside the transaction would hold it open for the whole set.
  // The totals travel as four arrays unnested by Postgres rather than as a VALUES list, because a
  // VALUES list binds four parameters per line and Postgres refuses a statement past 65,535 of them:
  // an invoice of about 16,400 lines could not be appended to at all. Four parameters, any length.
  const column = (read: (index: number) => number) =>
    ids.map((_, index) => String(read(index))).join(",")

  await transaction.execute(sql`
    update ${lineItems} set
      subtotal_cents = totals.subtotal_cents,
      tax_amount_cents = totals.tax_amount_cents,
      total_cents = totals.total_cents
    from unnest(
      string_to_array(${ids.join(",")}, ',')::uuid[],
      string_to_array(${column((index) => lineTotals[index]?.subtotalCents ?? 0)}, ',')::bigint[],
      string_to_array(${column((index) => lineTotals[index]?.taxAmountCents ?? 0)}, ',')::bigint[],
      string_to_array(${column((index) => lineTotals[index]?.totalCents ?? 0)}, ',')::bigint[]
    ) as totals(id, subtotal_cents, tax_amount_cents, total_cents)
    where ${lineItems.id} = totals.id
  `)

  return calculateInvoiceTotal(allInputs, invoice.currency, invoiceDiscount)
}

// A line binds about sixteen parameters, so one insert of a very long selection would pass the
// 65,535 Postgres allows a statement; a thousand lines a statement stays far inside it.
const LINE_INSERT_BATCH_SIZE = 1000

function chunkLines<Line>(lines: Line[]): Line[][] {
  const batches: Line[][] = []

  for (let index = 0; index < lines.length; index += LINE_INSERT_BATCH_SIZE) {
    batches.push(lines.slice(index, index + LINE_INSERT_BATCH_SIZE))
  }

  return batches
}
