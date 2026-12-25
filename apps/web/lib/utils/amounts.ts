import { type FieldPath, type FieldValues, type UseFormReturn } from "react-hook-form"

import { type z } from "zod"

import {
  getAmountRefusal,
  getTypedAmountDigits,
  hasCurrencyDigits,
  requireAmount
} from "@remit/core"

import i18n from "@/lib/i18n/i18n"

// What the forms and their actions share about the amounts typed in them. A schema keeps each
// amount as the text that was typed. A form that names its own currency checks it there with
// `refineAmounts`, and its action converts it with `requireAmount`. For the others only the
// database knows the currency, so the action checks and converts in one step with
// `convertTypedAmount`.

type TypedAmounts = {
  currency: string
  amounts: { path: PropertyKey[]; value: string | null }[]
  tooLargeMessage?: string
}

// For the refinement of the whole object, which sees the currency beside the amounts. Zod runs it
// even when the currency was refused, and an amount cannot be read in a code with no minor unit. An
// amount that is no number at all already has a message from the schema of the form, so it gets no
// second one here.
export function refineAmounts(
  { currency, amounts, tooLargeMessage }: TypedAmounts,
  context: z.RefinementCtx
): void {
  if (!hasCurrencyDigits(currency)) return

  for (const { path, value } of amounts) {
    const message = value === null ? null : getRefusalMessage(value, currency, tooLargeMessage)

    if (message !== null) context.addIssue({ code: "custom", path, message })
  }
}

// Carries a message for the person who typed the amount, so an action's error handler returns it.
export class RefusedAmountError extends Error {}

// The currency is the one the database holds, never one the browser sent. Null is an amount that
// was left empty. One that was typed and cannot be stored throws, so that it is never saved as no
// rate, no budget or no cap.
export function convertTypedAmount(
  value: string,
  currency: string,
  tooLargeMessage?: string
): number
export function convertTypedAmount(value: string | null, currency: string): number | null
export function convertTypedAmount(
  value: string | null,
  currency: string,
  tooLargeMessage?: string
): number | null {
  if (value === null) return null

  const message = getRefusalMessage(value, currency, tooLargeMessage)

  if (message !== null) throw new RefusedAmountError(message)

  return requireAmount(value, currency)
}

// For the controls of such a form that change what an amount or a percentage may hold: the currency
// and the kind of a discount. react-hook-form validates only the field that changed, so without
// this one typed first keeps the verdict it had before. Empty ones are left alone, or the change
// would ask for them before they were reached.
export function revalidateAmounts<TValues extends FieldValues, TContext, TOutput>(
  form: UseFormReturn<TValues, TContext, TOutput>,
  names: FieldPath<TValues>[]
): void {
  void form.trigger(names.filter((name) => form.getValues(name)))
}

// Null when the currency can store the amount, and for text that is no amount at all, which the
// schema of each form refuses in words of its own.
function getRefusalMessage(
  value: string,
  currency: string,
  tooLargeMessage = i18n.t("errors.amountTooLarge")
): string | null {
  switch (getAmountRefusal(value, currency)) {
    case "tooManyDecimals":
      return i18n.t("errors.amountDecimals", {
        currency,
        decimals: getTypedAmountDigits(currency)
      })
    case "tooLarge":
      return tooLargeMessage
    case "malformed":
    case null:
      return null
  }
}
