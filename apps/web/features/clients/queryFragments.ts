import { and, count, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm"

import { database } from "@/database"
import { clients, creditNotes, invoices } from "@/database/schema"

import { OUTSTANDING_INVOICE_STATUSES } from "./services"

// The currency a client is shown in. Reading the column alone would leave a client that follows the
// instance default out of the filter for the very code its row shows.
export function getClientCurrencySql(defaultCurrency: string) {
  return sql<string>`coalesce(${clients.currency}, ${defaultCurrency})`
}

// The aggregates every client read joins against, extracted from queries.ts because all of
// listClients, getClientsSummary and the detail read build the same ones and the file was at its
// line ceiling. They are `.as()` subqueries rather than lateral joins so one client with a thousand
// invoices does not turn the list read into a per-row aggregate.
// What each client still owes, one row per currency it is billed in: the sum over its sent and paid
// invoices of the one per-invoice outstanding definition, credit notes netted and clamped per
// invoice. A read that wants one row per client joins on the currency too. It is the SQL form of
// `services/calculateOutstandingBalance.ts`'s `calculateOutstandingBalanceCents`, and summing the
// per-invoice figure rather than subtracting a client's payments from its invoice totals is what keeps
// one over-credited invoice from hiding what another still owes. Payments are read through
// `invoices.amount_paid_cents`, the aggregate `features/payments/paymentWrites.ts` keeps equal to the
// live payment rows, so no join fans out one invoice row per payment.
//
// The per-invoice expression restates `features/invoices/queryFragments.ts`'s
// `getInvoiceOutstandingSql` rather than importing it: the invoices server barrel reaches this
// feature's own server graph, so the import would close a cycle. `__tests__/clientOutstanding
// .integration.test.ts` holds this sum equal to the pure definition.
//
// The open invoices of one client can each hold a valid amount and pass the safe integer range
// together. Their sum is only shown, and whether it is above zero survives the rounding, so it is
// read as the nearest number, where `readStoredAmount` would fail the whole client list.
export function getClientOutstandingSubquery() {
  const credited = database
    .select({
      invoiceId: creditNotes.invoiceId,
      creditedCents: sql<number>`coalesce(sum(${creditNotes.totalCents}), 0)`.as("credited_cents")
    })
    .from(creditNotes)
    .where(isNull(creditNotes.deletedAt))
    .groupBy(creditNotes.invoiceId)
    .as("client_invoice_credited")

  return database
    .select({
      clientId: invoices.clientId,
      currency: invoices.currency,
      outstandingCents:
        sql`coalesce(sum(greatest(${invoices.totalCents} - coalesce(${credited.creditedCents}, 0) - ${invoices.amountPaidCents}, 0)), 0)`
          .mapWith(Number)
          .as("outstanding_cents")
    })
    .from(invoices)
    .leftJoin(credited, eq(credited.invoiceId, invoices.id))
    .where(
      and(
        isNotNull(invoices.clientId),
        isNull(invoices.deletedAt),
        inArray(invoices.status, OUTSTANDING_INVOICE_STATUSES)
      )
    )
    .groupBy(invoices.clientId, invoices.currency)
    .as("client_outstanding")
}

// The clients that owe anything in any currency, one row each. A balance alone cannot say it: a
// client that owes only in another currency than its own has a balance of zero.
export function getOwingClientsSubquery() {
  const outstanding = getClientOutstandingSubquery()

  return database
    .selectDistinct({ clientId: outstanding.clientId })
    .from(outstanding)
    .where(gt(outstanding.outstandingCents, 0))
    .as("owing_clients")
}

export function getClientInvoiceCountSubquery() {
  return database
    .select({
      clientId: invoices.clientId,
      invoiceCount: count().as("invoice_count")
    })
    .from(invoices)
    .where(and(isNotNull(invoices.clientId), isNull(invoices.deletedAt)))
    .groupBy(invoices.clientId)
    .as("client_invoice_counts")
}
