import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { TooltipProvider } from "@/components/ui"

import { type TaxRateListItem } from "../../../schemas"
import { TaxRateFormDialog, type TaxRateFormState } from "../TaxRateFormDialog"

const mocks = vi.hoisted(() => ({
  createTaxRate: vi.fn(),
  updateTaxRate: vi.fn()
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: {},
    ready: true,
    locales: {}
  })
}))

vi.mock("../../../mutations", () => ({
  createTaxRate: mocks.createTaxRate,
  updateTaxRate: mocks.updateTaxRate
}))

const taxRate: TaxRateListItem = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "QST",
  percentage: "9.975",
  isDefault: false
}

function renderDialog(formState: TaxRateFormState) {
  return render(
    <TooltipProvider>
      <TaxRateFormDialog formState={formState} onOpenChange={vi.fn()} onSaved={vi.fn()} />
    </TooltipProvider>
  )
}

async function typePercentage(value: string) {
  const user = userEvent.setup()
  const input = screen.getByLabelText("settings.taxRates.percentage")

  await user.clear(input)

  if (value !== "") await user.type(input, value)

  return user
}

describe("tax rate form", () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mocks.createTaxRate.mockResolvedValue({ data: { taxRate } })
    mocks.updateTaxRate.mockResolvedValue({ data: { taxRate } })
  })

  afterEach(cleanup)

  test("sends the six decimals that were typed", async () => {
    renderDialog({ mode: "edit", taxRate })

    expect(screen.getByLabelText("settings.taxRates.percentage")).toHaveValue(9.975)

    const user = await typePercentage("33.333333")

    await user.click(screen.getByRole("button", { name: "settings.taxRates.saveEdit" }))

    await waitFor(() =>
      expect(mocks.updateTaxRate).toHaveBeenCalledWith({
        id: taxRate.id,
        name: "QST",
        percentage: "33.333333"
      })
    )
  })

  test.each([
    { problem: "seven decimals", typed: "9.1234567" },
    { problem: "nothing typed", typed: "" }
  ])("shows an error and cannot be saved with $problem", async ({ typed }) => {
    renderDialog({ mode: "edit", taxRate })

    await typePercentage(typed)

    expect(
      await screen.findByText(
        "Tax rate percentage must be a number from 0 to 100 with at most 6 decimals."
      )
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "settings.taxRates.saveEdit" })).toBeDisabled()
  })
})
