import { toMajorUnits } from "@remit/core"

import {
  calculateInvoiceTotal,
  toInvoiceColumnDiscount,
  type InvoiceLineItemInput
} from "@/features/invoices/services"

import { type RecurringInvoiceBlueprintLine } from "../schemas"

const OVERAGE_CHECK_HOURS = "8760"

// Throws `UnsafeAmountError` when the invoice of a schedule would have an amount too large to hold.
// The job that raises the invoice (`jobs.ts`) has nobody to answer, so the actions that save the
// schedule price it first, with the calculator the job uses.
//
// How many hours will be worked beyond a retainer is not known then, so its rate is checked against
// a year of them, as `startTimer` checks the rate of a timer. More hours than that can still fail
// the job.
export function refuseUnsafeInvoice(
  blueprint: RecurringInvoiceBlueprintLine[],
  { currency, overageRateCents }: { currency: string; overageRateCents: number | null }
): void {
  const lines: InvoiceLineItemInput[] = blueprint.map((line) => ({
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    discount: toInvoiceColumnDiscount(line),
    taxPercentage: line.taxPercentage
  }))

  if (overageRateCents !== null) {
    lines.push({
      quantity: OVERAGE_CHECK_HOURS,
      unitPrice: toMajorUnits(overageRateCents, currency),
      discount: null,
      taxPercentage: "0"
    })
  }

  calculateInvoiceTotal(lines, currency)
}
