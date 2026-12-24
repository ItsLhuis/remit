import { and, eq, isNull, lt, ne, sql } from "drizzle-orm"

import { jobAuditActor, type AuditEventMap, writeAuditEntryBestEffort } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { enqueueJob } from "@/lib/jobs"

import { database } from "@/database"
import { invoices } from "@/database/schema"

import { emitInvoiceLateFeeApplied } from "./events"
import { getInvoiceCreditedTotalsSubquery } from "./queryFragments"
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

type LateFeeCandidateRow = {
  id: string
  clientId: string | null
  status: (typeof invoices.$inferSelect)["status"]
  currency: string
  dueDate: Date | null
  paidAt: Date | null
  totalCents: number
  amountPaidCents: number
  creditedCents: number
  lateFeeCents: number | null
}

export async function applyLateFees(now: Date): Promise<void> {
  const policy = await getLateFeePolicy()

  if (!policy.enabled) return

  const candidates = await getLateFeeCandidates(now)
  const skips: LateFeeSkip[] = []

  for (const candidate of candidates) {
    const assessment = assessLateFee(candidate, policy, now)

    if (!assessment.charge) {
      skips.push({ invoiceId: candidate.id, reason: assessment.reason })

      continue
    }

    const totalCents = calculateTotalWithLateFee(candidate, assessment.feeCents)

    if (totalCents === null) {
      skips.push({ invoiceId: candidate.id, reason: "total_too_large" })

      continue
    }

    const charged = await chargeLateFee(candidate, { feeCents: assessment.feeCents, totalCents })

    if (!charged) continue

    await writeAuditEntryBestEffort("invoice.late_fee.applied", {
      actor: jobAuditActor("invoice.overdue.sweep"),
      target: { type: "invoice", id: candidate.id },
      metadata: {
        clientId: candidate.clientId,
        feeCents: assessment.feeCents,
        daysLate: assessment.daysLate,
        policy: describePolicy(policy)
      }
    })

    await emitInvoiceLateFeeApplied({
      invoiceId: candidate.id,
      clientId: candidate.clientId,
      feeCents: assessment.feeCents,
      daysLate: assessment.daysLate
    })
    await enqueueJob("invoice.pdf.render", { invoiceId: candidate.id })
  }

  logSkips(skips)
}

// Writing to an issued invoice is legitimate here and nowhere else in this module's neighbourhood.
// Every other write path refuses a non-draft because editing one would revise what the client
// already agreed to; a late fee revises nothing — it is a consequence of the client not paying by
// the date the same document named, and the audit entry beside it records when and under which
// policy it was charged.
//
// The conditional UPDATE is the idempotency guard, and it is a claim rather than a read followed by
// a write: `late_fee_cents IS NULL` means "never assessed", so two workers racing the same night
// both pass the assessment and exactly one row comes back from this statement. It also re-checks
// `paid_at` in the same statement, so a payment that committed after the candidate was read turns
// the charge into a miss rather than billing a client who has just settled.
//
// The fee is added into `total_cents` in the same statement rather than sitting beside it, so every
// surface that already asks what an invoice is worth or what is outstanding stays correct without
// knowing late fees exist, and `chk_invoices_amount_paid` still admits a payment for the full
// amount now due.
//
// The new total is written as the number that was checked for being too large to hold, not added up
// again in SQL, so the statement also requires the total that check started from. An invoice whose
// total moved in between is left for the next night.
//
// The same statement clears `pdf_upload_id`, and the sweep then enqueues a render. The stored PDF is
// what every later reminder and receipt attaches, and one priced before the fee would state a total
// the invoice no longer has beside a mail asking for the new one. The stale object
// is left where it is; the client already holds it as the copy they were sent.
async function chargeLateFee(
  candidate: LateFeeCandidateRow,
  { feeCents, totalCents }: { feeCents: number; totalCents: number }
): Promise<boolean> {
  const [charged] = await database
    .update(invoices)
    .set({
      lateFeeCents: feeCents,
      totalCents,
      pdfUploadId: null
    })
    .where(
      and(
        eq(invoices.id, candidate.id),
        eq(invoices.totalCents, candidate.totalCents),
        isNull(invoices.lateFeeCents),
        ne(invoices.status, "draft"),
        isNull(invoices.paidAt),
        isNull(invoices.deletedAt)
      )
    )
    .returning({ id: invoices.id })

  return Boolean(charged)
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

// `late_fee_cents IS NULL` narrows the scan to invoices that have never been assessed, which is the
// same predicate the claim above re-checks. The grace period is not expressed here: the service owns
// every rule about when a fee is due, and duplicating the window in SQL would let the two disagree.
async function getLateFeeCandidates(now: Date): Promise<LateFeeCandidateRow[]> {
  const credited = getInvoiceCreditedTotalsSubquery()

  const rows = await database
    .select({
      id: invoices.id,
      clientId: invoices.clientId,
      status: invoices.status,
      currency: invoices.currency,
      dueDate: invoices.dueDate,
      paidAt: invoices.paidAt,
      totalCents: invoices.totalCents,
      amountPaidCents: invoices.amountPaidCents,
      creditedCents: sql<number>`coalesce(${credited.creditedCents}, 0)`,
      lateFeeCents: invoices.lateFeeCents
    })
    .from(invoices)
    .leftJoin(credited, eq(credited.invoiceId, invoices.id))
    .where(
      and(
        ne(invoices.status, "draft"),
        isNull(invoices.paidAt),
        isNull(invoices.lateFeeCents),
        lt(invoices.dueDate, toUtcDay(now)),
        isNull(invoices.deletedAt)
      )
    )

  return rows.map((row) => ({
    ...row,
    totalCents: Number(row.totalCents),
    amountPaidCents: Number(row.amountPaidCents),
    creditedCents: Number(row.creditedCents),
    lateFeeCents: row.lateFeeCents === null ? null : Number(row.lateFeeCents)
  }))
}

// Recorded in the audit entry so the invoice detail can say what was charged and under which terms
// without re-reading settings that may have changed since. The percentage goes in as decimal text,
// because audit metadata holds integers only and `numeric(5,2)` admits 1.5;
// `lateFeeAuditMetadataSchema` in `schemas.ts` reads it back as a number.
function describePolicy(policy: Extract<LateFeePolicy, { enabled: true }>): LateFeeAuditPolicy {
  return policy.kind === "percentage"
    ? { kind: "percentage", percentage: policy.percentage, graceDays: policy.graceDays }
    : { kind: "fixed", amountCents: policy.amountCents, graceDays: policy.graceDays }
}

function toUtcDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()))
}
