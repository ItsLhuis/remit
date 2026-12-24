import { useState } from "react"

import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, describe, expect, test, vi } from "vitest"

import { CurrencySelect } from "../CurrencySelect"

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

type HarnessProps = {
  initialValue: string
  storedCode: string | null
}

const Harness = ({ initialValue, storedCode }: HarnessProps) => {
  const [value, setValue] = useState(initialValue)

  return <CurrencySelect value={value} storedCode={storedCode} onValueChangeAction={setValue} />
}

async function openList(): Promise<string[]> {
  await userEvent.click(screen.getByRole("combobox"))

  return screen.getAllByRole("option").map((option) => option.textContent ?? "")
}

afterEach(cleanup)

// Not a plain wrapper around Radix: what it offers depends on the row being edited, and a wrong list
// leaves a record that cannot be saved or lets a withdrawn currency into a new one.
describe("CurrencySelect", () => {
  test("offers current currencies by their ISO name, sorted by it", async () => {
    render(<Harness initialValue="EUR" storedCode={null} />)

    const options = await openList()

    expect(options).toEqual(expect.arrayContaining(["VNDDong", "XOFCFA Franc BCEAO"]))
    expect(options).toEqual(expect.arrayContaining(["OMRRial Omani", "EUREuro"]))
    expect(options.indexOf("AFNAfghani")).toBeLessThan(options.indexOf("ZARRand"))
    expect(options.indexOf("ZARRand")).toBeLessThan(options.indexOf("PLNZloty"))
  })

  test("leaves out withdrawn, fund and metal codes for a new record", async () => {
    render(<Harness initialValue="EUR" storedCode={null} />)

    const options = await openList()

    expect(options.filter((option) => /^(EEK|BGN|CHE|XAU|XXX)/.test(option))).toEqual([])
  })

  test("keeps the row's withdrawn currency on offer after another one is picked", async () => {
    render(<Harness initialValue="EEK" storedCode="EEK" />)

    expect(screen.getByRole("combobox")).toHaveTextContent("EEKKroon")

    await openList()
    await userEvent.click(screen.getByRole("option", { name: /^EUR/ }))

    expect(screen.getByRole("combobox")).toHaveTextContent("EUREuro")

    await openList()
    await userEvent.click(screen.getByRole("option", { name: /^EEK/ }))

    expect(screen.getByRole("combobox")).toHaveTextContent("EEKKroon")
  })

  test("asks for a currency when a new record's default is withdrawn", () => {
    render(<Harness initialValue="BGN" storedCode={null} />)

    expect(screen.getByRole("combobox")).toHaveTextContent("common.fields.selectCurrency")
  })
})
