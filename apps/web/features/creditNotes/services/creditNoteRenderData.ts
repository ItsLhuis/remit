import { formatCurrency, formatQuantity, formatUnitPrice } from "@remit/core"

// The pure services entry rather than the feature barrel: that barrel re-exports components, which
// reach `lib/auth` and validate the environment at import time — a runtime dependency a pure service
// must not acquire.
import {
  buildBusinessMergeValues,
  buildClientMergeValues,
  buildPaymentMergeValues,
  mergeDay,
  mergeDiscount,
  mergePercentage,
  mergeText,
  type MergeBusiness,
  type MergeClient,
  type MergeDiscount,
  type MergePayment,
  type TemplateRenderData
} from "@/features/templates/services"

// The merge values a credit note document renders with. It mirrors `MERGE_VARIABLES.credit_note` in
// `features/templates/services/mergeVariables.ts` exactly: every variable that type whitelists gets
// a key here, because a token whose key is missing renders as the raw `{{...}}` source instead of
// blank. The two lists have to be edited together.
//
// A credit note carries the `payment.*` group even though it takes no payment: it refunds one, and
// the bank details are how the money goes back. That is why the whitelist includes it here and not
// on a proposal.

export type CreditNoteRenderCreditNote = {
  number: string
  reason: string | null
  currency: string
  subtotalCents: number
  taxAmountCents: number
  totalCents: number
  issuedAt: Date | null
  // The number of the invoice this note corrects. A credit note that does not name what it corrects
  // is not a valid correction, which is why every layout is expected to print it.
  invoiceNumber: string
}

export type CreditNoteRenderClient = MergeClient

export type CreditNoteRenderBusiness = MergeBusiness

export type CreditNoteRenderPayment = MergePayment

export type CreditNoteRenderLineItem = MergeDiscount & {
  description: string
  unit: string | null
  quantity: string
  unitPrice: string
  taxPercentageSnapshot: string
  subtotalCents: number
  taxAmountCents: number
  totalCents: number
}

export type CreditNoteRenderDataInput = {
  creditNote: CreditNoteRenderCreditNote
  client: CreditNoteRenderClient | null
  business: CreditNoteRenderBusiness
  payment: CreditNoteRenderPayment
  lineItems: readonly CreditNoteRenderLineItem[]
  locale: string
}

export function buildCreditNoteRenderData({
  creditNote,
  client,
  business,
  payment,
  lineItems,
  locale
}: CreditNoteRenderDataInput): TemplateRenderData {
  const money = (cents: number): string => formatCurrency(cents, creditNote.currency, locale)

  return {
    values: {
      ...buildClientMergeValues(client),
      "creditNote.number": creditNote.number,
      "creditNote.reason": mergeText(creditNote.reason),
      "creditNote.currency": creditNote.currency,
      "creditNote.subtotal": money(creditNote.subtotalCents),
      "creditNote.tax": money(creditNote.taxAmountCents),
      "creditNote.total": money(creditNote.totalCents),
      "creditNote.issueDate": mergeDay(creditNote.issuedAt, locale),
      "creditNote.invoiceNumber": creditNote.invoiceNumber,
      ...buildBusinessMergeValues(business),
      ...buildPaymentMergeValues(payment)
    },
    lineItems: lineItems.map((item) => ({
      "lineItem.description": item.description,
      "lineItem.unit": mergeText(item.unit),
      "lineItem.quantity": formatQuantity(item.quantity, locale),
      "lineItem.unitPrice": formatUnitPrice(item.unitPrice, creditNote.currency, locale),
      "lineItem.discount": mergeDiscount(item, { currency: creditNote.currency, locale }),
      "lineItem.taxPercentage": mergePercentage(item.taxPercentageSnapshot, locale),
      "lineItem.subtotal": money(item.subtotalCents),
      "lineItem.taxAmount": money(item.taxAmountCents),
      "lineItem.total": money(item.totalCents)
    }))
  }
}
