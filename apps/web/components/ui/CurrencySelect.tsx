"use client"

import { type Ref, useCallback, useMemo } from "react"

import { listSelectableCurrencies, type Currency } from "@remit/core"

import { useTranslation } from "@/lib/i18n"

import { cn } from "@/lib/utils"

import { Button } from "@/components/ui/Button"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/Select"

const CUSTOM_CURRENCIES = new Set(["DKK", "SEK", "NOK", "EUR", "USD", "CAD", "GBP", "AUD", "NZD"])

type CurrencySelectProps = {
  ref?: Ref<HTMLButtonElement>
  id?: string
  value?: string
  // The currency the record holds in the database, or null for a new one. It stays on offer when it
  // has been withdrawn. Required, so that an edit form cannot leave it out and lose the code.
  storedCode: string | null
  onValueChangeAction?: (value: string) => void
  onCurrencySelectAction?: (currency: Currency) => void
  name?: string
  placeholder?: string
  currencies?: "custom" | "all"
  variant?: "default" | "small"
  valid?: boolean
  disabled?: boolean
  clearable?: boolean
}

const CurrencySelect = ({
  ref,
  id,
  value,
  storedCode,
  onValueChangeAction,
  onCurrencySelectAction,
  name,
  placeholder,
  currencies = "all",
  variant = "default",
  valid = true,
  disabled,
  clearable = false
}: CurrencySelectProps) => {
  const { t } = useTranslation()

  const resolvedPlaceholder = placeholder ?? t("common.fields.selectCurrency")

  const options = useMemo(
    () =>
      listSelectableCurrencies(storedCode)
        .filter(({ code }) => currencies === "all" || CUSTOM_CURRENCIES.has(code))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [currencies, storedCode]
  )

  // Radix renders an empty trigger for a value that has no item, which is what a new record gets
  // when its default currency has been withdrawn. An empty value shows the placeholder instead.
  const isOffered = options.some(({ code }) => code === value)
  const selectedValue = value && !isOffered ? "" : value

  const handleValueChange = useCallback(
    (newValue: string) => {
      const fullCurrencyData = options.find((currency) => currency.code === newValue)

      if (!fullCurrencyData) return

      onValueChangeAction?.(newValue)
      onCurrencySelectAction?.(fullCurrencyData)
    },
    [options, onValueChangeAction, onCurrencySelectAction]
  )

  const handleClear = useCallback(() => onValueChangeAction?.(""), [onValueChangeAction])

  return (
    <div data-slot="currency-select" className="flex items-center gap-2">
      <Select
        value={selectedValue}
        onValueChange={handleValueChange}
        name={name}
        disabled={disabled}
      >
        <SelectTrigger
          ref={ref}
          id={id}
          className={cn("flex-1", variant === "small" && "w-fit flex-none gap-2")}
          data-valid={valid}
          aria-invalid={!valid}
        >
          {selectedValue && variant === "small" ? (
            <SelectValue placeholder={resolvedPlaceholder}>
              <span>{selectedValue}</span>
            </SelectValue>
          ) : (
            <SelectValue placeholder={resolvedPlaceholder} />
          )}
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((currency) => (
              <SelectItem key={currency.code} value={currency.code}>
                <div className="flex w-full items-center gap-2">
                  <span className="text-muted-foreground w-8 text-left text-sm">
                    {currency.code}
                  </span>
                  <span>{currency.name}</span>
                </div>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {clearable && value ? (
        <Button type="button" variant="outline" onClick={handleClear} disabled={disabled}>
          {t("common.actions.clear")}
        </Button>
      ) : null}
    </div>
  )
}

export { CurrencySelect }
