import {
  allocateAmount,
  calculatePercentage,
  getAmountDigits,
  priceLine,
  toSafeAmount
} from "@remit/core"

export type InvoiceDiscount =
  { type: "percentage"; percentage: string } | { type: "fixed"; amountCents: number }

export type InvoiceLineItemInput = {
  quantity: string
  unitPrice: string
  discount: InvoiceDiscount | null
  taxPercentage: string
}

export type InvoiceLineTotals = {
  subtotalCents: number
  taxAmountCents: number
  totalCents: number
}

export type InvoiceTotals = {
  subtotalCents: number
  discountAmountTotalCents: number
  taxAmountCents: number
  totalCents: number
}

type AllocatedLine = {
  grossCents: number
  discountCents: number
  netCents: number
  taxPercentage: string
  documentDiscountShareCents: number
  taxableCents: number
  taxAmountCents: number
}

type Allocation = {
  lines: AllocatedLine[]
  subtotalCents: number
  lineDiscountTotalCents: number
  documentDiscountCents: number
  taxAmountCents: number
  totalCents: number
}

// Duplicated from features/proposals/services/calculateProposalTotal.ts rather than imported: an
// invoice is a legally distinct document whose arithmetic must not shift when the proposal side is
// changed, and reaching across a feature boundary for it is forbidden either way (architecture.md).
// The two must agree today, which is why a proposal converted to an invoice re-prices through this
// function and the integration test asserts the totals match.
//
// Discount precedence, in the order the money is reduced:
//
//   1. gross      = round(quantity × unitPrice)                  — the line before any discount
//   2. line       = percentage → round(gross × pct/100)
//                   fixed      → min(amountCents, gross)          — a fixed discount never inverts a line
//   3. net        = gross − line discount
//   4. document   = percentage → round(Σ net × pct/100)
//                   fixed      → min(amountCents, Σ net)          — applied to the post-line-discount net,
//                                                                   never to the gross, so the two discount
//                                                                   levels compound rather than stack
//   5. taxable_i  = net_i − the line's share of the document discount
//   6. tax        = Σ round(taxable_i × taxPercentage_i / 100)
//
// Step 5 is what makes mixed tax rates correct: a document-level discount has to reduce the taxable
// base of each line in proportion to that line, otherwise a 10%-taxed line and a 23%-taxed line
// would both be taxed on their undiscounted amount and the total would over-collect tax.
export function calculateInvoiceTotal(
  lineItems: InvoiceLineItemInput[],
  currency: string,
  invoiceDiscount?: InvoiceDiscount | null
): InvoiceTotals {
  const allocation = allocate(lineItems, currency, invoiceDiscount ?? null)

  const discountAmountTotalCents =
    allocation.lineDiscountTotalCents + allocation.documentDiscountCents

  return {
    subtotalCents: allocation.subtotalCents,
    discountAmountTotalCents,
    taxAmountCents: allocation.taxAmountCents,
    totalCents: allocation.totalCents
  }
}

// The persisted `line_items` columns. `totalCents` is taxable + tax rather than net + tax, so the
// lines sum exactly to the invoice's `totalCents` even when a document discount is present.
export function calculateInvoiceLineTotals(
  lineItems: InvoiceLineItemInput[],
  currency: string,
  invoiceDiscount?: InvoiceDiscount | null
): InvoiceLineTotals[] {
  return allocate(lineItems, currency, invoiceDiscount ?? null).lines.map((line) => ({
    subtotalCents: line.netCents,
    taxAmountCents: line.taxAmountCents,
    totalCents: line.taxableCents + line.taxAmountCents
  }))
}

function allocate(
  lineItems: InvoiceLineItemInput[],
  currency: string,
  discount: InvoiceDiscount | null
): Allocation {
  const digits = getAmountDigits(currency)

  const lines = lineItems.map((item) => {
    const grossCents = priceLine(item, digits)
    const discountCents = applyDiscount(grossCents, item.discount)

    return {
      grossCents,
      discountCents,
      netCents: grossCents - discountCents,
      taxPercentage: item.taxPercentage
    }
  })

  // The core operations refuse an amount too large to hold, and a plain sum does not. The subtotal
  // and the total are checked because every other sum here is at most one of them.
  const subtotalCents = toSafeAmount(lines.reduce((total, line) => total + line.grossCents, 0))
  const lineDiscountTotalCents = lines.reduce((total, line) => total + line.discountCents, 0)
  const netTotalCents = subtotalCents - lineDiscountTotalCents

  // At most the net total, so it is zero whenever every line is free and there is no weight to
  // share it over.
  const documentDiscountCents = applyDiscount(netTotalCents, discount)
  const shares = allocateAmount(
    documentDiscountCents,
    lines.map((line) => line.netCents)
  )

  const allocated = lines.map((line, index) => {
    const documentDiscountShareCents = shares[index] ?? 0
    const taxableCents = line.netCents - documentDiscountShareCents

    return {
      ...line,
      documentDiscountShareCents,
      taxableCents,
      taxAmountCents: calculatePercentage(taxableCents, line.taxPercentage)
    }
  })

  const taxAmountCents = allocated.reduce((total, line) => total + line.taxAmountCents, 0)

  return {
    lines: allocated,
    subtotalCents,
    lineDiscountTotalCents,
    documentDiscountCents,
    taxAmountCents,
    totalCents: toSafeAmount(netTotalCents - documentDiscountCents + taxAmountCents)
  }
}

function applyDiscount(baseCents: number, discount: InvoiceDiscount | null): number {
  if (!discount) return 0

  if (discount.type === "percentage") return calculatePercentage(baseCents, discount.percentage)

  return Math.min(toSafeAmount(discount.amountCents), baseCents)
}
