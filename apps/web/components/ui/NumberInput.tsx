"use client"

import { type ComponentProps } from "react"

import {
  addDecimals,
  isDecimalText,
  parseDecimal,
  toDecimalText,
  toPlainDecimal
} from "@remit/core"

import { cn } from "@/lib/utils"

import { Button } from "@/components/ui/Button"
import { Icon } from "@/components/ui/Icon"
import { Input } from "@/components/ui/Input"

// Exact, because a float makes 0.2 + 0.01 into 0.21000000000000002, which a field that limits its
// decimals refuses. `Number` turns text such as ".5" into a plain decimal first; what it writes
// with an exponent, or cannot read at all, is left to float arithmetic.
function addStep(value: string, step: number): string {
  const base = parseDecimal(isDecimalText(value) ? value : String(Number(value)))
  const delta = parseDecimal(String(step))

  if (!base || !delta) return String(Number(value) + step)

  return toPlainDecimal(toDecimalText(addDecimals(base, delta)))
}

type NumberInputProps = ComponentProps<"input"> & {
  step?: number
}

// Defaults to the native number input; a caller that needs to accept non-numeric interim text (an
// arithmetic expression mid-type) can pass type="text" and still gets the same stepper buttons and
// clamping math below, which read the text of the current value rather than relying on the input's
// own type-driven parsing.
const NumberInput = ({
  className,
  type = "number",
  value,
  onChange,
  min,
  max,
  step = 1,
  disabled,
  ...props
}: NumberInputProps) => {
  const hasValue = value !== undefined && value !== ""
  const numericMin = min !== undefined && min !== "" ? Number(min) : undefined
  const numericMax = max !== undefined && max !== "" ? Number(max) : undefined

  const base = String(hasValue ? value : (numericMin ?? 0))
  const decremented = addStep(base, -step)
  const incremented = addStep(base, step)

  const canDecrement =
    !disabled && (!hasValue || numericMin === undefined || Number(decremented) >= numericMin)

  const canIncrement =
    !disabled && (!hasValue || numericMax === undefined || Number(incremented) <= numericMax)

  const changeTo = (stepped: string) => {
    if (!onChange) return

    let next = stepped

    if (numericMin !== undefined && Number(next) < numericMin) next = String(numericMin)
    if (numericMax !== undefined && Number(next) > numericMax) next = String(numericMax)

    const event = {
      target: { value: next }
    } as React.ChangeEvent<HTMLInputElement>

    onChange(event)
  }

  return (
    <div data-slot="number-input" className={cn("relative flex items-center", className)}>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={!canDecrement}
        onClick={() => changeTo(decremented)}
        aria-label="Decrease"
        tabIndex={-1}
        className="text-muted-foreground absolute left-0.5 z-10"
      >
        <Icon name="Minus" aria-hidden="true" />
      </Button>
      <Input
        {...props}
        type={type}
        value={value}
        onChange={onChange}
        min={min}
        max={max}
        disabled={disabled}
        className="[appearance:textfield] px-8 text-center [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={!canIncrement}
        onClick={() => changeTo(incremented)}
        aria-label="Increase"
        tabIndex={-1}
        className="text-muted-foreground absolute right-0.5 z-10"
      >
        <Icon name="Plus" aria-hidden="true" />
      </Button>
    </div>
  )
}

export { NumberInput }
