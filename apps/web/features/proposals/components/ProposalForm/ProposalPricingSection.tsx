"use client"

import { Fragment, useMemo } from "react"

import { useWatch, type Control } from "react-hook-form"

import {
  hasCurrencyDigits,
  readTypedAmount,
  readTypedPercentage,
  readTypedQuantity,
  readTypedUnitPrice,
  UnsafeAmountError
} from "@remit/core"

import { type ProposalFormInputValues } from "../../schemas"
import {
  calculateProposalLineTotals,
  calculateProposalTotal,
  type ProposalDiscount,
  type ProposalLineItemInput,
  type ProposalLineTotals,
  type ProposalTotals
} from "../../services"
import { type ProposalTaxRateOption } from "../../types"

import { ProposalLineItemsField } from "./ProposalLineItemsField"
import { ProposalTotalsPanel } from "./ProposalTotalsPanel"

// Mirrors the schema's coercion without its validation: the live totals panel has to price a row
// the moment it is typed, long before the row is valid, so a value that cannot be read, a negative
// one included, reads as zero rather than blocking the preview. The committed numbers always come
// from the server, which runs the same pure service over the parsed values.
function toPreviewLine(
  item: Partial<ProposalFormInputValues["lineItems"][number]> | undefined,
  currency: string,
  taxPercentages: Map<string, string>
): ProposalLineItemInput {
  return {
    quantity: readTypedQuantity(item?.quantity),
    unitPrice: readTypedUnitPrice(item?.unitPrice),
    discount: toPreviewDiscount(item, currency),
    taxPercentage: taxPercentages.get(item?.taxRateId ?? "") ?? "0"
  }
}

type PreviewDiscountValues = Partial<
  Pick<ProposalFormInputValues, "discountKind" | "discountPercentage" | "discountAmount">
>

function toPreviewDiscount(
  values: PreviewDiscountValues | undefined,
  currency: string
): ProposalDiscount | null {
  if (values?.discountKind === "percentage") {
    return { type: "percentage", percentage: readTypedPercentage(values.discountPercentage) }
  }

  if (values?.discountKind === "fixed") {
    return { type: "fixed", amountCents: readTypedAmount(values.discountAmount, currency) }
  }

  return null
}

type ProposalPreview = {
  totals: ProposalTotals
  lineTotals: ProposalLineTotals[]
}

// A proposal too large to hold previews as zero, like any other value that cannot be read. This
// runs while React renders, so letting the refusal through would take the form down. Saving the
// same values is refused with a message (`handleProposalActionError` in mutationContext.ts).
function previewProposal(
  lineItems: ProposalLineItemInput[],
  currency: string,
  discount: ProposalDiscount | null
): ProposalPreview {
  try {
    return {
      totals: calculateProposalTotal(lineItems, currency, discount),
      lineTotals: calculateProposalLineTotals(lineItems, currency, discount)
    }
  } catch (error) {
    if (!(error instanceof UnsafeAmountError)) throw error

    return { totals: calculateProposalTotal([], currency), lineTotals: [] }
  }
}

type ProposalPricingSectionProps = {
  control: Control<ProposalFormInputValues>
  taxRates: ProposalTaxRateOption[]
  defaultCurrency: string
  locale: string
  errorMessage?: string
  disabled: boolean
  onDiscountTermsChange: () => void
}

const ProposalPricingSection = ({
  control,
  taxRates,
  defaultCurrency,
  locale,
  errorMessage,
  disabled,
  onDiscountTermsChange
}: ProposalPricingSectionProps) => {
  // Named fields, never the whole form: an unnamed useWatch subscribes to every field, so a
  // keystroke in the notes textarea would re-price the document and re-render every line-item row.
  // The pricing lives here rather than in ProposalForm so that the fields above are outside the
  // subscription entirely.
  const [currency, discountKind, discountPercentage, discountAmount, lineItems] = useWatch({
    control,
    name: ["currency", "discountKind", "discountPercentage", "discountAmount", "lineItems"]
  })

  const taxPercentages = useMemo(
    () => new Map(taxRates.map((taxRate) => [taxRate.id, taxRate.percentage])),
    [taxRates]
  )

  const resolvedCurrency = hasCurrencyDigits(currency) ? currency : defaultCurrency

  const previewLines = useMemo(
    () => (lineItems ?? []).map((item) => toPreviewLine(item, resolvedCurrency, taxPercentages)),
    [lineItems, resolvedCurrency, taxPercentages]
  )

  const previewDiscount = toPreviewDiscount(
    { discountKind, discountPercentage, discountAmount },
    resolvedCurrency
  )

  const { totals, lineTotals } = previewProposal(previewLines, resolvedCurrency, previewDiscount)

  return (
    <Fragment>
      <ProposalLineItemsField
        control={control}
        taxRates={taxRates}
        currency={resolvedCurrency}
        locale={locale}
        lineTotalsCents={lineTotals.map((line) => line.totalCents)}
        discountKinds={(lineItems ?? []).map((item) => item?.discountKind ?? "none")}
        errorMessage={errorMessage}
        disabled={disabled}
        onDiscountTermsChange={onDiscountTermsChange}
      />
      <ProposalTotalsPanel totals={totals} currency={resolvedCurrency} locale={locale} />
    </Fragment>
  )
}

export { ProposalPricingSection }
