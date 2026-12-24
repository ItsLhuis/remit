import { z } from "zod"

import { isPercentage, PERCENTAGE_DECIMALS, toPlainDecimal } from "@remit/core"

import i18n from "@/lib/i18n/i18n"

const TAX_RATE_NAME_MAX_LENGTH = 80

export const taxRateFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, i18n.t("settings.taxRates.validation.nameRequired"))
    .max(
      TAX_RATE_NAME_MAX_LENGTH,
      i18n.t("settings.taxRates.validation.nameTooLong", {
        count: TAX_RATE_NAME_MAX_LENGTH
      })
    ),
  percentage: z
    .string()
    .trim()
    .refine(isPercentage, {
      message: i18n.t("settings.taxRates.validation.percentageInvalid", {
        decimals: PERCENTAGE_DECIMALS
      })
    })
    .transform(toPlainDecimal)
})

export type TaxRateFormInputValues = z.input<typeof taxRateFormSchema>

export const createTaxRateSchema = taxRateFormSchema

export const updateTaxRateSchema = taxRateFormSchema.extend({
  id: z.uuid(i18n.t("settings.taxRates.validation.idInvalid"))
})

export const taxRateIdSchema = z.object({
  id: z.uuid(i18n.t("settings.taxRates.validation.idInvalid"))
})

export type TaxRateListItem = {
  id: string
  name: string
  percentage: string
  isDefault: boolean
}
