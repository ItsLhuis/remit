"use client"

import { Fragment, useMemo } from "react"

import { useWatch, type Control } from "react-hook-form"

import {
  readTypedAmount,
  readTypedPercentage,
  readTypedQuantity,
  readTypedUnitPrice,
  UnsafeAmountError
} from "@remit/core"

import { type CreditNoteFormInputValues } from "../../schemas"
import {
  calculateCreditNoteLineTotals,
  calculateCreditNoteTotal,
  type CreditNoteDiscount,
  type CreditNoteLineItemInput,
  type CreditNoteLineTotals,
  type CreditNoteTotals
} from "../../services"
import { type CreditNoteTaxRateOption } from "../../types"

import { CreditNoteLineItemsField } from "./CreditNoteLineItemsField"
import { CreditNoteTotalsPanel } from "./CreditNoteTotalsPanel"

type PreviewLineValues = Partial<CreditNoteFormInputValues["lineItems"][number]>

// Mirrors the schema's coercion without its validation: the live totals panel has to price a row
// the moment it is typed, long before the row is valid, so a value that cannot be read, a negative
// one included, reads as zero rather than blocking the preview. The committed numbers always come
// from the server, which runs the same pure service over the parsed values.
function toPreviewDiscount(
  item: PreviewLineValues | undefined,
  currency: string
): CreditNoteDiscount | null {
  if (item?.discountKind === "percentage") {
    return { type: "percentage", percentage: readTypedPercentage(item.discountPercentage) }
  }

  if (item?.discountKind === "fixed") {
    return { type: "fixed", amountCents: readTypedAmount(item.discountAmount, currency) }
  }

  return null
}

function toPreviewLine(
  item: PreviewLineValues | undefined,
  currency: string,
  taxPercentages: Map<string, string>
): CreditNoteLineItemInput {
  return {
    quantity: readTypedQuantity(item?.quantity),
    unitPrice: readTypedUnitPrice(item?.unitPrice),
    discount: toPreviewDiscount(item, currency),
    taxPercentage: taxPercentages.get(item?.taxRateId ?? "") ?? "0"
  }
}

type CreditNotePreview = {
  totals: CreditNoteTotals
  lineTotals: CreditNoteLineTotals[]
}

// A credit note too large to hold previews as zero, like any other value that cannot be read. This
// runs while React renders, so letting the refusal through would take the form down. Saving the
// same values is refused with a message (`handleCreditNoteActionError` in mutationContext.ts).
function previewCreditNote(
  lineItems: CreditNoteLineItemInput[],
  currency: string
): CreditNotePreview {
  try {
    return {
      totals: calculateCreditNoteTotal(lineItems, currency),
      lineTotals: calculateCreditNoteLineTotals(lineItems, currency)
    }
  } catch (error) {
    if (!(error instanceof UnsafeAmountError)) throw error

    return { totals: calculateCreditNoteTotal([], currency), lineTotals: [] }
  }
}

type CreditNotePricingSectionProps = {
  control: Control<CreditNoteFormInputValues>
  taxRates: CreditNoteTaxRateOption[]
  currency: string
  locale: string
  outstandingCents: number
  errorMessage?: string
  disabled: boolean
  onDiscountTermsChange: () => void
}

const CreditNotePricingSection = ({
  control,
  taxRates,
  currency,
  locale,
  outstandingCents,
  errorMessage,
  disabled,
  onDiscountTermsChange
}: CreditNotePricingSectionProps) => {
  // Named fields, never the whole form: an unnamed useWatch subscribes to every field, so a
  // keystroke in the reason textarea would re-price the document and re-render every line-item row.
  const lineItems = useWatch({ control, name: "lineItems" })

  const taxPercentages = useMemo(
    () => new Map(taxRates.map((taxRate) => [taxRate.id, taxRate.percentage])),
    [taxRates]
  )

  const previewLines = useMemo(
    () => (lineItems ?? []).map((item) => toPreviewLine(item, currency, taxPercentages)),
    [lineItems, currency, taxPercentages]
  )

  const { totals, lineTotals } = previewCreditNote(previewLines, currency)

  return (
    <Fragment>
      <CreditNoteLineItemsField
        control={control}
        taxRates={taxRates}
        currency={currency}
        locale={locale}
        lineTotalsCents={lineTotals.map((line) => line.totalCents)}
        discountKinds={(lineItems ?? []).map((item) => item?.discountKind ?? "none")}
        errorMessage={errorMessage}
        disabled={disabled}
        onDiscountTermsChange={onDiscountTermsChange}
      />
      <CreditNoteTotalsPanel
        totals={totals}
        outstandingCents={outstandingCents}
        currency={currency}
        locale={locale}
      />
    </Fragment>
  )
}

export { CreditNotePricingSection }
