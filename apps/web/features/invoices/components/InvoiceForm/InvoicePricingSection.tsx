"use client"

import { Fragment, useMemo } from "react"

import { useWatch, type Control } from "react-hook-form"

import {
  hasCurrencyDigits,
  parseAmountToCents,
  parseDecimal,
  PERCENTAGE_DECIMALS,
  powerOfTen,
  QUANTITY_DECIMALS,
  toDecimalText,
  UnsafeAmountError,
  type Decimal
} from "@remit/core"

import { type InvoiceFormInputValues } from "../../schemas"
import {
  calculateInvoiceLineTotals,
  calculateInvoiceTotal,
  type InvoiceDiscount,
  type InvoiceLineItemInput,
  type InvoiceLineTotals,
  type InvoiceTotals
} from "../../services"
import { type InvoiceTaxRateOption } from "../../types"

import { InvoiceLineItemsField } from "./InvoiceLineItemsField"
import { InvoiceTotalsPanel } from "./InvoiceTotalsPanel"

const HUNDRED_PERCENT = 100n * powerOfTen(PERCENTAGE_DECIMALS)

// Mirrors the schema's coercion without its validation: the live totals panel has to price a row
// the moment it is typed, long before the row is valid, so a value that cannot be read, a negative
// one included, reads as zero rather than blocking the preview. The committed numbers always come
// from the server, which runs the same pure service over the parsed values.
//
// "1." is on the way to "1.5", so it reads as 1 and the totals do not drop to zero in between.
function toTypedDecimal(value: string | undefined, scale: number): Decimal {
  const decimal = parseDecimal((value ?? "").trim().replace(/\.$/, ""), { scale })

  return decimal && decimal.units > 0n ? decimal : { units: 0n, scale }
}

function toPercentage(value: string | undefined): string {
  const { units, scale } = toTypedDecimal(value, PERCENTAGE_DECIMALS)

  return toDecimalText({ units: units > HUNDRED_PERCENT ? HUNDRED_PERCENT : units, scale })
}

function toUnitPrice(value: string): string {
  return parseAmountToCents(value) === null ? "0" : value.trim()
}

function toPreviewLine(
  item: Partial<InvoiceFormInputValues["lineItems"][number]> | undefined,
  taxPercentages: Map<string, string>
): InvoiceLineItemInput {
  return {
    quantity: toDecimalText(toTypedDecimal(item?.quantity, QUANTITY_DECIMALS)),
    unitPrice: toUnitPrice(item?.unitPrice ?? ""),
    discount: toPreviewDiscount(item?.discountKind, item?.discountPercentage, item?.discountAmount),
    taxPercentage: taxPercentages.get(item?.taxRateId ?? "") ?? "0"
  }
}

function toPreviewDiscount(
  kind: string | undefined,
  percentage: string | undefined,
  amount: string | undefined
): InvoiceDiscount | null {
  if (kind === "percentage") return { type: "percentage", percentage: toPercentage(percentage) }
  if (kind === "fixed") return { type: "fixed", amountCents: parseAmountToCents(amount ?? "") ?? 0 }

  return null
}

type InvoicePreview = {
  totals: InvoiceTotals
  lineTotals: InvoiceLineTotals[]
}

// An invoice too large to hold previews as zero, like any other value that cannot be read. This
// runs while React renders, so letting the refusal through would take the form down. Saving the
// same values is refused with a message (`handleInvoiceActionError` in mutationContext.ts).
function previewInvoice(
  lineItems: InvoiceLineItemInput[],
  currency: string,
  discount: InvoiceDiscount | null
): InvoicePreview {
  try {
    return {
      totals: calculateInvoiceTotal(lineItems, currency, discount),
      lineTotals: calculateInvoiceLineTotals(lineItems, currency, discount)
    }
  } catch (error) {
    if (!(error instanceof UnsafeAmountError)) throw error

    return { totals: calculateInvoiceTotal([], currency), lineTotals: [] }
  }
}

type InvoicePricingSectionProps = {
  control: Control<InvoiceFormInputValues>
  taxRates: InvoiceTaxRateOption[]
  defaultCurrency: string
  locale: string
  errorMessage?: string
  disabled: boolean
}

const InvoicePricingSection = ({
  control,
  taxRates,
  defaultCurrency,
  locale,
  errorMessage,
  disabled
}: InvoicePricingSectionProps) => {
  // Named fields, never the whole form: an unnamed useWatch subscribes to every field, so a
  // keystroke in the notes textarea would re-price the document and re-render every line-item row.
  // The pricing lives here rather than in InvoiceForm so that the fields above are outside the
  // subscription entirely.
  const [currency, discountKind, discountPercentage, discountAmount, lineItems] = useWatch({
    control,
    name: ["currency", "discountKind", "discountPercentage", "discountAmount", "lineItems"]
  })

  const taxPercentages = useMemo(
    () => new Map(taxRates.map((taxRate) => [taxRate.id, taxRate.percentage])),
    [taxRates]
  )

  const previewLines = useMemo(
    () => (lineItems ?? []).map((item) => toPreviewLine(item, taxPercentages)),
    [lineItems, taxPercentages]
  )

  const previewDiscount = toPreviewDiscount(discountKind, discountPercentage, discountAmount)

  const resolvedCurrency = hasCurrencyDigits(currency) ? currency : defaultCurrency

  const { totals, lineTotals } = previewInvoice(previewLines, resolvedCurrency, previewDiscount)

  return (
    <Fragment>
      <InvoiceLineItemsField
        control={control}
        taxRates={taxRates}
        currency={resolvedCurrency}
        locale={locale}
        lineTotalsCents={lineTotals.map((line) => line.totalCents)}
        discountKinds={(lineItems ?? []).map((item) => item?.discountKind ?? "none")}
        errorMessage={errorMessage}
        disabled={disabled}
      />
      <InvoiceTotalsPanel totals={totals} currency={resolvedCurrency} locale={locale} />
    </Fragment>
  )
}

export { InvoicePricingSection }
