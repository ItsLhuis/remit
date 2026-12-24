import { useState } from "react"

import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, describe, expect, test } from "vitest"

import { NumberInput } from "../NumberInput"

type HarnessProps = {
  initialValue: string
  type?: "number" | "text"
  min?: number
  max?: number
  step?: number
}

const Harness = ({ initialValue, ...props }: HarnessProps) => {
  const [value, setValue] = useState(initialValue)

  return (
    <NumberInput
      {...props}
      aria-label="Rate"
      value={value}
      onChange={(event) => setValue(event.target.value)}
    />
  )
}

async function press(name: "Increase" | "Decrease") {
  await userEvent.click(screen.getByRole("button", { name }))
}

afterEach(cleanup)

// Not a plain wrapper around an input: its buttons do arithmetic, and a sum with a float's stray
// digits is refused by a field that limits its decimals.
describe("NumberInput", () => {
  test.each([
    { value: "0.2", button: "Increase" as const, expected: "0.21" },
    { value: "2.675", button: "Increase" as const, expected: "2.685" },
    { value: ".2", button: "Increase" as const, expected: "0.21" },
    { value: "2.49", button: "Increase" as const, expected: "2.5" },
    { value: "0.07", button: "Decrease" as const, expected: "0.06" }
  ])("steps $value to exactly $expected", async ({ value, button, expected }) => {
    render(<Harness initialValue={value} min={0} max={100} step={0.01} />)

    await press(button)

    expect(screen.getByLabelText("Rate")).toHaveDisplayValue(expected)
  })

  test.each([
    { value: "0.2", button: "Increase" as const, bound: "0.3" },
    { value: "0.4", button: "Decrease" as const, bound: "0.3" }
  ])("steps $value onto the bound $bound and no further", async ({ value, button, bound }) => {
    const bounds = button === "Increase" ? { max: Number(bound) } : { min: Number(bound) }

    render(<Harness initialValue={value} step={0.1} {...bounds} />)

    await press(button)

    expect(screen.getByLabelText("Rate")).toHaveDisplayValue(bound)
    expect(screen.getByRole("button", { name: button })).toBeDisabled()
  })

  test("offers no step that would pass a bound", () => {
    render(<Harness initialValue="99.995" min={99.99} max={100} step={0.01} />)

    expect(screen.getByRole("button", { name: "Increase" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Decrease" })).toBeDisabled()
  })

  test("brings a value from outside the bounds back to the nearest one", async () => {
    render(<Harness initialValue="150" min={0} max={100} step={0.01} />)

    await press("Decrease")

    expect(screen.getByLabelText("Rate")).toHaveDisplayValue("100")
  })

  test("starts from the lowest value when it is empty", async () => {
    render(<Harness initialValue="" min={1} max={10} />)

    await press("Increase")

    expect(screen.getByLabelText("Rate")).toHaveDisplayValue("2")
  })

  test("offers no step between bounds when its text is not a number", () => {
    render(<Harness initialValue="10+5" type="text" min={0} max={100} />)

    expect(screen.getByRole("button", { name: "Increase" })).toBeDisabled()
    expect(screen.getByRole("button", { name: "Decrease" })).toBeDisabled()
  })
})
