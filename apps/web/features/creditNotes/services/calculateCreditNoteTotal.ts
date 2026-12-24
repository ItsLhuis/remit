import { calculatePercentage, getAmountDigits, priceLine, toSafeAmount } from "@remit/core"

export type CreditNoteDiscount =
  { type: "percentage"; percentage: string } | { type: "fixed"; amountCents: number }

export type CreditNoteLineItemInput = {
  quantity: string
  unitPrice: string
  discount: CreditNoteDiscount | null
  taxPercentage: string
}

export type CreditNoteLineTotals = {
  subtotalCents: number
  taxAmountCents: number
  totalCents: number
}

export type CreditNoteTotals = {
  subtotalCents: number
  taxAmountCents: number
  totalCents: number
}

type PricedLine = {
  netCents: number
  taxAmountCents: number
}

type PricedCreditNote = CreditNoteTotals & {
  lines: PricedLine[]
}

// The credit-note arithmetic, deliberately one level simpler than
// features/invoices/services/calculateInvoiceTotal.ts, and duplicated rather than imported for the
// same reason that one is: a credit note is a legally distinct document whose figures must not move
// when the invoice side is changed, and reaching across a feature boundary is forbidden anyway
// (architecture.md).
//
// The difference that matters is the meaning of `subtotalCents`. An invoice records its discount in
// its own `discount_amount_total_cents` column, so its subtotal is the gross and the total is
// subtotal − discount + tax. `credit_notes` has no discount column — only subtotal, tax and total,
// all constrained `>= 0` by `chk_credit_notes_totals` — so the subtotal here is already NET of line
// discounts and the identity is exactly `total = subtotal + tax`. A gross subtotal would leave the
// discount unrepresentable in the stored row.
//
// There is no document-level discount for the same reason: the table has nowhere to record one, and
// a credit note that needs to be smaller is simply written for a smaller amount.
//
//   1. gross = round(quantity × unitPrice)
//   2. line  = percentage → round(gross × pct/100)
//              fixed      → min(amountCents, gross)   — a fixed discount never inverts a line
//   3. net   = gross − line discount
//   4. tax   = round(net × taxPercentage / 100)
export function calculateCreditNoteTotal(
  lineItems: CreditNoteLineItemInput[],
  currency: string
): CreditNoteTotals {
  const { subtotalCents, taxAmountCents, totalCents } = priceCreditNote(lineItems, currency)

  return { subtotalCents, taxAmountCents, totalCents }
}

// The persisted `line_items` columns. Every line's total is its own net plus its own tax, so the
// lines sum exactly to the credit note's `total_cents`.
export function calculateCreditNoteLineTotals(
  lineItems: CreditNoteLineItemInput[],
  currency: string
): CreditNoteLineTotals[] {
  return priceCreditNote(lineItems, currency).lines.map((line) => ({
    subtotalCents: line.netCents,
    taxAmountCents: line.taxAmountCents,
    totalCents: line.netCents + line.taxAmountCents
  }))
}

function priceCreditNote(lineItems: CreditNoteLineItemInput[], currency: string): PricedCreditNote {
  const digits = getAmountDigits(currency)

  const lines = lineItems.map((item) => {
    const grossCents = priceLine(item, digits)
    const netCents = grossCents - applyDiscount(grossCents, item.discount)

    return { netCents, taxAmountCents: calculatePercentage(netCents, item.taxPercentage) }
  })

  const subtotalCents = lines.reduce((total, line) => total + line.netCents, 0)
  const taxAmountCents = lines.reduce((total, line) => total + line.taxAmountCents, 0)

  return {
    lines,
    subtotalCents,
    taxAmountCents,
    // The core operations refuse an amount too large to hold, and a plain sum does not. Checking
    // the total covers the other sums: none of them is negative, so each is at most the total.
    totalCents: toSafeAmount(subtotalCents + taxAmountCents)
  }
}

function applyDiscount(baseCents: number, discount: CreditNoteDiscount | null): number {
  if (!discount) return 0

  if (discount.type === "percentage") return calculatePercentage(baseCents, discount.percentage)

  return Math.min(toSafeAmount(discount.amountCents), baseCents)
}
