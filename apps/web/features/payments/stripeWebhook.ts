import Stripe from "stripe"

import { z } from "zod"

import { type AuditActor, writeAuditEntryBestEffort } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { database } from "@/database"

import { emitInvoiceSettled, emitPaymentReceived } from "./events"
import { revalidatePaymentPaths } from "./mutationContext"
import { recordStripePaymentWrite, type StripePaymentRejectionReason } from "./paymentWrites"
import { fromStripeAmount } from "./services"

// The receiver behind `POST /api/webhooks/stripe`. It sits here rather than in the route so the
// route stays the thin HTTP shell `routes.md` asks for, and so the same logic is reachable from a
// test without a `Request`.
//
// Nothing is written before `constructEventAsync` returns. That call is the entire trust boundary:
// the request body is attacker-controlled until the signature over it verifies against
// `settings.stripe_webhook_secret`.

export type StripeWebhookOutcome =
  | { status: "recorded"; paymentId: string; invoiceId: string; settled: boolean }
  | { status: "duplicate"; paymentId: string }
  | { status: "ignored"; reason: "unhandled_event" | "unlinked_intent" }
  | { status: "rejected"; reason: StripePaymentRejectionReason }

export type StripeWebhookFailure = "not_configured" | "invalid_signature"

export type StripeWebhookResult = { data: StripeWebhookOutcome } | { error: StripeWebhookFailure }

export type StripeWebhookRequest = {
  payload: string
  signature: string | null
  ipAddress: string | null
  userAgent: string | null
}

const STRIPE_API_VERSION = "2026-10-28.endive"

// Only for an event whose signature verified: that signature is what makes the caller Stripe. An
// event that fails it is recorded as `anonymous`, since nothing about its sender was proven.
const STRIPE_WEBHOOK_ACTOR: AuditActor = {
  type: "system",
  name: "stripe.webhook",
  onBehalfOfUserId: null,
  authMethod: "provider_signature"
}

// The contract with whatever starts a Checkout Session or Payment Intent for a Remit invoice: the
// invoice id travels in the intent's metadata under this key. It is namespaced because a
// self-hoster's Stripe account may serve other integrations whose intents reach this same endpoint;
// an intent without the key is somebody else's and is acknowledged without a write.
const stripePaymentIntentSchema = z.object({
  id: z.string().trim().min(1),
  amount_received: z.number().int().positive(),
  currency: z.string().trim().length(3),
  created: z.number().int().positive(),
  metadata: z.object({ remit_invoice_id: z.uuid() })
})

export async function handleStripeWebhook(
  request: StripeWebhookRequest
): Promise<StripeWebhookResult> {
  if (!request.signature) return { error: "invalid_signature" }

  const configuration = await getStripeConfiguration()

  if (!configuration) return { error: "not_configured" }

  const event = await verifyStripeEvent(request.payload, request.signature, configuration)

  if (!event) {
    await writeAuditEntryBestEffort("payment.stripe.signature_rejected", {
      actor: { type: "anonymous" },
      ipAddress: request.ipAddress,
      userAgent: request.userAgent,
      metadata: { route: "/api/webhooks/stripe" }
    })

    return { error: "invalid_signature" }
  }

  if (event.type !== "payment_intent.succeeded") {
    return { data: { status: "ignored", reason: "unhandled_event" } }
  }

  const parsed = stripePaymentIntentSchema.safeParse(event.data.object)

  if (!parsed.success) return { data: { status: "ignored", reason: "unlinked_intent" } }

  const invoiceId = parsed.data.metadata.remit_invoice_id
  const stripeAmount = parsed.data.amount_received
  const currency = parsed.data.currency.toUpperCase()

  const amountCents = fromStripeAmount(stripeAmount, currency)
  const result = await recordStripePaymentWrite({
    invoiceId,
    amountCents,
    currency,
    // Stripe stamps `created` in whole seconds since the epoch.
    paidAt: new Date(parsed.data.created * 1000),
    stripePaymentIntentId: parsed.data.id
  })

  if (result.status === "duplicate") {
    return { data: { status: "duplicate", paymentId: result.paymentId } }
  }

  // A verified event Remit refuses is worth a permanent record: it means Stripe moved money that the
  // aggregate could not accept, and somebody has to reconcile it by hand. Stripe's own integer and
  // currency are what that person finds in Stripe, and `amountCents` is null when they do not
  // convert.
  if (result.status === "rejected") {
    logger.error(
      { action: "handleStripeWebhook", invoiceId, reason: result.reason },
      "Stripe payment could not be recorded"
    )

    await writeAuditEntryBestEffort("payment.stripe.rejected", {
      actor: STRIPE_WEBHOOK_ACTOR,
      target: { type: "invoice", id: invoiceId },
      metadata: {
        reason: result.reason,
        paymentIntentId: parsed.data.id,
        amountCents,
        stripeAmount,
        currency
      },
      ipAddress: request.ipAddress,
      userAgent: request.userAgent
    })

    return { data: { status: "rejected", reason: result.reason } }
  }

  const { payment } = result

  await writeAuditEntryBestEffort("payment.stripe.recorded", {
    actor: STRIPE_WEBHOOK_ACTOR,
    target: { type: "payment", id: payment.paymentId },
    metadata: {
      invoiceId: payment.invoiceId,
      paymentIntentId: parsed.data.id,
      amountCents: payment.amountCents,
      amountPaidCents: payment.amountPaidCents,
      currency: payment.currency,
      settled: payment.settled
    },
    ipAddress: request.ipAddress,
    userAgent: request.userAgent
  })
  await emitPaymentReceived({
    paymentId: payment.paymentId,
    invoiceId: payment.invoiceId,
    userId: null
  })

  if (payment.settled) {
    await emitInvoiceSettled({ invoiceId: payment.invoiceId, userId: null })
  }

  revalidatePaymentPaths({
    id: payment.invoiceId,
    projectId: payment.projectId,
    clientId: payment.clientId
  })

  return {
    data: {
      status: "recorded",
      paymentId: payment.paymentId,
      invoiceId: payment.invoiceId,
      settled: payment.settled
    }
  }
}

// Both secrets are read as one unit. The webhook secret is what verifies the signature; the API key
// is only there because the SDK client requires one to exist, and neither value leaves this
// function — a `null` return is the whole story a caller gets.
async function getStripeConfiguration(): Promise<{
  secretKey: string
  webhookSecret: string
} | null> {
  const row = await database.query.settings.findFirst({
    columns: { stripeSecretKey: true, stripeWebhookSecret: true }
  })

  if (!row?.stripeSecretKey || !row.stripeWebhookSecret) return null

  return { secretKey: row.stripeSecretKey, webhookSecret: row.stripeWebhookSecret }
}

// The thrown error is dropped rather than logged: its message quotes the signature header and the
// payload prefix it failed against, and a forged request is exactly the case that reaches it.
async function verifyStripeEvent(
  payload: string,
  signature: string,
  configuration: { secretKey: string; webhookSecret: string }
): Promise<Stripe.Event | null> {
  const stripe = new Stripe(configuration.secretKey, { apiVersion: STRIPE_API_VERSION })

  try {
    return await stripe.webhooks.constructEventAsync(
      payload,
      signature,
      configuration.webhookSecret
    )
  } catch {
    return null
  }
}
