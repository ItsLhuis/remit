"use server"

import { t } from "@/lib/i18n/server"

import { writeAuditEntry } from "@/lib/audit"

import { enqueueJob } from "@/lib/jobs"

import { emitInvoiceSettled, emitPaymentReceived } from "./events"
import {
  emptyToNull,
  handlePaymentActionError,
  requirePaymentDelete,
  requirePaymentWrite,
  revalidatePaymentPaths,
  toPaymentAuditEntry,
  toPaymentErrorMessage
} from "./mutationContext"
import {
  recordPaymentWrite,
  type AppliedPaymentAudit,
  restorePaymentWrite,
  settleInvoiceWrite,
  softDeletePaymentWrite,
  updatePaymentWrite
} from "./paymentWrites"
import { paymentIdSchema, recordPaymentSchema, updatePaymentSchema } from "./schemas"
import {
  type InvoiceSettlementResult,
  type PaymentActor,
  type PaymentMutationResult
} from "./types"

export async function recordPayment(input: unknown): Promise<PaymentMutationResult> {
  const gate = await requirePaymentWrite()

  if ("error" in gate) return gate

  const parsed = recordPaymentSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const result = await recordPaymentWrite(
      {
        invoiceId: parsed.data.invoiceId,
        method: parsed.data.method,
        amount: parsed.data.amount,
        paidAt: parsed.data.paidAt,
        reference: emptyToNull(parsed.data.reference),
        notes: emptyToNull(parsed.data.notes)
      },
      (executor, payment) =>
        writeAuditEntry(executor, "payment.recorded", {
          ...toPaymentAuditEntry(context, payment.paymentId),
          metadata: {
            invoiceId: payment.invoiceId,
            method: parsed.data.method,
            amountCents: payment.amountCents,
            amountPaidCents: payment.amountPaidCents,
            currency: payment.currency,
            settled: payment.settled
          }
        })
    )

    if (result.status === "rejected") return { error: toPaymentErrorMessage(result.reason) }

    const { payment } = result

    await emitPaymentReceived({
      paymentId: payment.paymentId,
      invoiceId: payment.invoiceId,
      userId: context.userId
    })

    if (payment.settled) {
      await emitInvoiceSettled({ invoiceId: payment.invoiceId, userId: context.userId })

      // The receipt goes out only once the invoice is fully settled, not on every part payment:
      // `email_payment_receipt` thanks the client for paying, and sending it against a remaining
      // balance would tell them they are square when they are not. Routed through the render job so
      // it carries the invoice PDF, and a no-op if that PDF already exists.
      await enqueueJob("invoice.pdf.render", { invoiceId: payment.invoiceId, email: "receipt" })
    }

    revalidatePaymentPaths({
      id: payment.invoiceId,
      projectId: payment.projectId,
      clientId: payment.clientId
    })

    return { data: { id: payment.paymentId } }
  } catch (error) {
    return handlePaymentActionError(error, {
      action: "recordPayment",
      userId: context.userId,
      fallbackMessage: t("payments.errors.recordFailed")
    })
  }
}

export async function updatePayment(input: unknown): Promise<PaymentMutationResult> {
  const gate = await requirePaymentWrite()

  if ("error" in gate) return gate

  const parsed = updatePaymentSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const result = await updatePaymentWrite(
      {
        id: parsed.data.id,
        method: parsed.data.method,
        amount: parsed.data.amount,
        paidAt: parsed.data.paidAt,
        reference: emptyToNull(parsed.data.reference),
        notes: emptyToNull(parsed.data.notes)
      },
      (executor, payment) =>
        writeAuditEntry(executor, "payment.updated", {
          ...toPaymentAuditEntry(context, payment.paymentId),
          metadata: {
            invoiceId: payment.invoiceId,
            method: parsed.data.method,
            amountCents: payment.amountCents,
            amountPaidCents: payment.amountPaidCents,
            currency: payment.currency,
            settled: payment.settled
          }
        })
    )

    if (result.status === "rejected") return { error: toPaymentErrorMessage(result.reason) }

    const { payment } = result

    if (payment.settled) {
      await emitInvoiceSettled({ invoiceId: payment.invoiceId, userId: context.userId })
    }

    revalidatePaymentPaths({
      id: payment.invoiceId,
      projectId: payment.projectId,
      clientId: payment.clientId
    })

    return { data: { id: payment.paymentId } }
  } catch (error) {
    return handlePaymentActionError(error, {
      action: "updatePayment",
      userId: context.userId,
      fallbackMessage: t("payments.errors.updateFailed")
    })
  }
}

export async function restorePayment(input: unknown): Promise<PaymentMutationResult> {
  const gate = await requirePaymentDelete()

  if ("error" in gate) return gate

  const parsed = paymentIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const result = await restorePaymentWrite(parsed.data.id, (executor, payment) =>
      writeAuditEntry(executor, "payment.restored", {
        ...toPaymentAuditEntry(context, payment.paymentId),
        metadata: {
          invoiceId: payment.invoiceId,
          amountCents: payment.amountCents,
          amountPaidCents: payment.amountPaidCents,
          currency: payment.currency
        }
      })
    )

    if (result.status === "rejected") return { error: toPaymentErrorMessage(result.reason) }

    const { payment } = result

    revalidatePaymentPaths({
      id: payment.invoiceId,
      projectId: payment.projectId,
      clientId: payment.clientId
    })

    return { data: { id: payment.paymentId } }
  } catch (error) {
    return handlePaymentActionError(error, {
      action: "restorePayment",
      userId: context.userId,
      fallbackMessage: t("trash.errors.restoreFailed")
    })
  }
}

export async function softDeletePayment(input: unknown): Promise<PaymentMutationResult> {
  const gate = await requirePaymentDelete()

  if ("error" in gate) return gate

  const parsed = paymentIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const result = await softDeletePaymentWrite(parsed.data.id, (executor, payment) =>
      writeAuditEntry(executor, "payment.deleted", {
        ...toPaymentAuditEntry(context, payment.paymentId),
        metadata: {
          invoiceId: payment.invoiceId,
          amountCents: payment.amountCents,
          amountPaidCents: payment.amountPaidCents,
          currency: payment.currency,
          softDeleted: true
        }
      })
    )

    if (result.status === "rejected") return { error: toPaymentErrorMessage(result.reason) }

    const { payment } = result

    revalidatePaymentPaths({
      id: payment.invoiceId,
      projectId: payment.projectId,
      clientId: payment.clientId
    })

    return { data: { id: payment.paymentId } }
  } catch (error) {
    return handlePaymentActionError(error, {
      action: "softDeletePayment",
      userId: context.userId,
      fallbackMessage: t("payments.errors.deleteFailed")
    })
  }
}

// The bridge `markInvoicePaid` calls. The actor arrives already resolved by the invoice-side gate,
// so this path does not re-gate: it is not reachable from the client, only from a server action that
// has already proved the caller may record a payment. It stays quiet on `invoice.paid` and reports
// `settled` instead, leaving the emission to the action the user actually invoked. It writes
// `payment.recorded` itself; the caller writes `invoice.paid` through `auditSettlement`, in the
// same transaction that records the payment.
export async function recordInvoiceSettlement(
  invoiceId: string,
  actor: PaymentActor,
  auditSettlement: AppliedPaymentAudit
): Promise<InvoiceSettlementResult> {
  const result = await settleInvoiceWrite(
    { invoiceId, method: "other", paidAt: new Date() },
    async (executor, payment) => {
      await writeAuditEntry(executor, "payment.recorded", {
        ...toPaymentAuditEntry(actor, payment.paymentId),
        metadata: {
          invoiceId: payment.invoiceId,
          method: "other",
          amountCents: payment.amountCents,
          amountPaidCents: payment.amountPaidCents,
          currency: payment.currency,
          settled: payment.settled,
          source: "markInvoicePaid"
        }
      })
      await auditSettlement(executor, payment)
    }
  )

  if (result.status === "rejected") return { error: toPaymentErrorMessage(result.reason) }

  const { payment } = result

  await emitPaymentReceived({
    paymentId: payment.paymentId,
    invoiceId: payment.invoiceId,
    userId: actor.userId
  })

  return { data: { paymentId: payment.paymentId, settled: payment.settled } }
}
