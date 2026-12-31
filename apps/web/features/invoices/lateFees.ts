import { and, eq, isNull, lt, ne } from "drizzle-orm"

import { jobAuditActor, type AuditEventMap, writeAuditEntry } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { enqueueJob } from "@/lib/jobs"

import { database } from "@/database"
import { invoices } from "@/database/schema"
import { StoredAmountError } from "@/database/storedAmount"

import { emitInvoiceLateFeeApplied } from "./events"
import { readInvoiceCreditedCents } from "./queryFragments"
import {
  assessLateFee,
  calculateTotalWithLateFee,
  toLateFeePolicy,
  type LateFeePolicy,
  type LateFeeRefusal
} from "./services"

// The late-fee half of the nightly overdue sweep, in its own module rather than inside jobs.ts:
// that file is already near the 500-line ceiling, and the seam between "announce that an invoice
// went late" and "charge for it" is the one place it splits without cutting a job in half.
//
// It is not a `JobMap` entry of its own. The candidate set is the sweep's candidate set — issued,
// unpaid, past due, not deleted — so a second schedule would re-run the same query on the same
// clock for no gain, and two nightly jobs that must agree about which invoices are late is one more
// thing that can drift apart.

// The skips an operator is told about: a fee is due, and stays uncharged until a setting changes.
// Every other reason of `assessLateFee` is an ordinary state, such as an invoice inside its grace
// period, and logging those would bury these three every night.
const LOGGED_REASONS: readonly LateFeeSkipReason[] = [
  "fixed_fee_other_currency",
  "capped_fee_other_currency",
  "total_too_large"
]

type LateFeeAuditPolicy = AuditEventMap["invoice.late_fee.applied"]["policy"]

type LateFeeSkipReason = LateFeeRefusal | "total_too_large"

type LateFeeSkip = {
  invoiceId: string
  reason: LateFeeSkipReason
}

type EnabledLateFeePolicy = Extract<LateFeePolicy, { enabled: true }>

type LateFeeOutcome =
  | { charged: true; clientId: string | null; feeCents: number; daysLate: number }
  | { charged: false; reason: LateFeeSkipReason }

export async function applyLateFees(now: Date): Promise<void> {
  const policy = await getLateFeePolicy()

  if (!policy.enabled) return

  const skips: LateFeeSkip[] = []

  for (const invoiceId of await listLateFeeCandidateIds(now)) {
    const outcome = await chargeReadableInvoice(invoiceId, policy, now)

    if (!outcome) continue

    if (!outcome.charged) {
      skips.push({ invoiceId, reason: outcome.reason })

      continue
    }

    await emitInvoiceLateFeeApplied({
      invoiceId,
      clientId: outcome.clientId,
      feeCents: outcome.feeCents,
      daysLate: outcome.daysLate
    })
    await enqueueJob("invoice.pdf.render", { invoiceId })
  }

  logSkips(skips)
}

// An amount that cannot be read is a fault of that one invoice, and it would still be there on the
// next night, so the sweep reports it and goes on to the others. Any other error stops the sweep and
// the job tries again.
async function chargeReadableInvoice(
  invoiceId: string,
  policy: EnabledLateFeePolicy,
  now: Date
): Promise<LateFeeOutcome | null> {
  try {
    return await chargeLateFee(invoiceId, policy, now)
  } catch (error) {
    if (!(error instanceof StoredAmountError)) throw error

    logger.error({ action: "applyLateFees", invoiceId, err: error }, "Late fee not charged")

    return null
  }
}

// Writing to an issued invoice is legitimate here and nowhere else in this module's neighbourhood.
// Every other write path refuses a non-draft because editing one would revise what the client
// already agreed to; a late fee revises nothing — it is a consequence of the client not paying by
// the date the same document named, and the audit entry beside it records when and under which
// policy it was charged.
//
// The invoice is locked before anything is read from it, with the lock that every write of its
// payments, its credit notes or its total waits for (`lockInvoice` in
// `features/payments/paymentWrites.ts`). The fee is therefore priced on what is owed when it is
// charged, and a payment or a credit note that is saved during the sweep comes wholly before the fee
// or wholly after it. The credit notes are read by a statement of their own, after the lock, because
// the one that waits for it does not see what the other transaction committed in the meantime.
//
// The lock is the idempotency guard too: of two workers racing the same night, the second one reads
// the fee the first one charged, and `assessLateFee` refuses it.
//
// The fee is added into `total_cents` rather than sitting beside it, so every surface that already
// asks what an invoice is worth or what is outstanding stays correct without knowing late fees
// exist, and `chk_invoices_amount_paid` still admits a payment for the full amount now due.
//
// The same statement clears `pdf_upload_id`, and the sweep then enqueues a render. The stored PDF is
// what every later reminder and receipt attaches, and one priced before the fee would state a total
// the invoice no longer has beside a mail asking for the new one. The stale object
// is left where it is; the client already holds it as the copy they were sent.
async function chargeLateFee(
  invoiceId: string,
  policy: EnabledLateFeePolicy,
  now: Date
): Promise<LateFeeOutcome | null> {
  return database.transaction(async (transaction) => {
    const [invoice] = await transaction
      .select({
        clientId: invoices.clientId,
        status: invoices.status,
        currency: invoices.currency,
        dueDate: invoices.dueDate,
        paidAt: invoices.paidAt,
        totalCents: invoices.totalCents,
        amountPaidCents: invoices.amountPaidCents,
        lateFeeCents: invoices.lateFeeCents
      })
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), isNull(invoices.deletedAt)))
      .for("update")

    if (!invoice) return null

    const creditedCents = await readInvoiceCreditedCents(invoiceId, transaction)
    const assessment = assessLateFee({ ...invoice, creditedCents }, policy, now)

    if (!assessment.charge) return { charged: false, reason: assessment.reason }

    const { feeCents, daysLate } = assessment
    const totalCents = calculateTotalWithLateFee(invoice, feeCents)

    if (totalCents === null) return { charged: false, reason: "total_too_large" }

    await transaction
      .update(invoices)
      .set({ lateFeeCents: feeCents, totalCents, pdfUploadId: null })
      .where(eq(invoices.id, invoiceId))

    await writeAuditEntry(transaction, "invoice.late_fee.applied", {
      actor: jobAuditActor("invoice.overdue.sweep"),
      target: { type: "invoice", id: invoiceId },
      metadata: {
        clientId: invoice.clientId,
        feeCents,
        currency: invoice.currency,
        daysLate,
        policy: describePolicy(policy)
      }
    })

    return { charged: true, clientId: invoice.clientId, feeCents, daysLate }
  })
}

function logSkips(skips: readonly LateFeeSkip[]): void {
  for (const reason of LOGGED_REASONS) {
    const invoiceIds = skips.filter((skip) => skip.reason === reason).map((skip) => skip.invoiceId)

    if (invoiceIds.length === 0) continue

    logger.warn({ action: "applyLateFees", reason, invoiceIds }, "Late fee not charged")
  }
}

async function getLateFeePolicy(): Promise<LateFeePolicy> {
  const row = await database.query.settings.findFirst({
    columns: {
      defaultCurrency: true,
      lateFeeEnabled: true,
      lateFeeType: true,
      lateFeePercentage: true,
      lateFeeAmountCents: true,
      lateFeeGraceDays: true,
      lateFeeMaxCents: true
    }
  })

  return toLateFeePolicy(row ?? null)
}

// Only the ids, because one amount that cannot be read would fail the read of every invoice beside
// it. `late_fee_cents IS NULL` narrows the scan to invoices that have never been assessed. The grace
// period is not expressed here: the service owns every rule about when a fee is due, and duplicating
// the window in SQL would let the two disagree.
async function listLateFeeCandidateIds(now: Date): Promise<string[]> {
  const rows = await database
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        ne(invoices.status, "draft"),
        isNull(invoices.paidAt),
        isNull(invoices.lateFeeCents),
        lt(invoices.dueDate, toUtcDay(now)),
        isNull(invoices.deletedAt)
      )
    )

  return rows.map((row) => row.id)
}

// Recorded in the audit entry so the invoice detail can say what was charged and under which terms
// without re-reading settings that may have changed since. The percentage goes in as decimal text,
// because audit metadata holds integers only and a percentage can be 1.5;
// `lateFeeAuditMetadataSchema` in `schemas.ts` reads it back.
function describePolicy(policy: EnabledLateFeePolicy): LateFeeAuditPolicy {
  return policy.kind === "percentage"
    ? { kind: "percentage", percentage: policy.percentage, graceDays: policy.graceDays }
    : {
        kind: "fixed",
        amountCents: policy.amountCents,
        currency: policy.currency,
        graceDays: policy.graceDays
      }
}

function toUtcDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()))
}
