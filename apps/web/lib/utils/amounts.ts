import { type FieldPath, type FieldValues, type UseFormReturn } from "react-hook-form"

import { type z } from "zod"

import { getAmountRefusal, getTypedAmountDigits, hasCurrencyDigits } from "@remit/core"

import i18n from "@/lib/i18n/i18n"

// What the forms that name their own currency share about the amounts typed in them. A schema keeps
// each amount as the text that was typed and checks it here, and the action converts it with
// `requireAmount`.

type TypedAmounts = {
  currency: string
  amounts: { path: PropertyKey[]; value: string | null }[]
  tooLargeMessage?: string
}

// For the refinement of the whole object, which sees the currency beside the amounts. Zod runs it
// even when the currency was refused, and an amount cannot be read in a code with no minor unit. An
// amount that is no number at all is refused by its own field, so it gets no second message here.
export function refineAmounts(
  { currency, amounts, tooLargeMessage = i18n.t("errors.amountTooLarge") }: TypedAmounts,
  context: z.RefinementCtx
): void {
  if (!hasCurrencyDigits(currency)) return

  for (const { path, value } of amounts) {
    const refusal = value === null ? null : getAmountRefusal(value, currency)

    if (refusal === "tooManyDecimals") {
      const decimals = getTypedAmountDigits(currency)

      context.addIssue({
        code: "custom",
        path,
        message: i18n.t("errors.amountDecimals", { currency, decimals })
      })
    }

    if (refusal === "tooLarge") context.addIssue({ code: "custom", path, message: tooLargeMessage })
  }
}

// For the currency control of such a form. react-hook-form validates only the field that changed, so
// without this an amount typed first keeps the verdict of the currency before. Empty amounts are
// left alone, or choosing a currency would ask for them before they were reached.
export function revalidateAmounts<TValues extends FieldValues, TContext, TOutput>(
  form: UseFormReturn<TValues, TContext, TOutput>,
  names: FieldPath<TValues>[]
): void {
  void form.trigger(names.filter((name) => form.getValues(name)))
}
