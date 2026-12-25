import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { TooltipProvider } from "@/components/ui"

import { type InvoicingSettingsValues } from "../../../schemas"
import { InvoicingSettingsForm } from "../InvoicingSettingsForm"

const mocks = vi.hoisted(() => ({
  saveInvoicingSettings: vi.fn()
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() })
}))

vi.mock("../../../mutations", () => ({
  saveInvoicingSettings: mocks.saveInvoicingSettings
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } })
}))

const settings: InvoicingSettingsValues = {
  invoicePrefix: "INV-",
  numberPaddingWidth: 4,
  nextInvoiceNumber: 42,
  paymentTermsDays: 30,
  defaultNotesInvoice: "",
  defaultInvoiceFooter: "",
  defaultHourlyRate: "",
  lateFeeEnabled: true,
  lateFeeType: "percentage",
  lateFeePercentage: "7.5",
  lateFeeAmount: "",
  lateFeeGraceDays: 0,
  lateFeeMax: ""
}

function renderForm(initialValues: InvoicingSettingsValues): void {
  render(
    <TooltipProvider>
      <InvoicingSettingsForm initialValues={initialValues} />
    </TooltipProvider>
  )
}

async function chooseType(type: "Percentage" | "Fixed"): Promise<void> {
  await userEvent.click(screen.getByRole("combobox", { name: "settings.invoicing.lateFeeType" }))
  await userEvent.click(
    screen.getByRole("option", { name: `settings.invoicing.lateFeeType${type}` })
  )
}

async function replaceValue(label: string, value: string): Promise<void> {
  const field = screen.getByLabelText(label)

  await userEvent.clear(field)
  await userEvent.click(field)
  await userEvent.paste(value)
}

async function toggleLateFees(): Promise<void> {
  await userEvent.click(screen.getByRole("switch", { name: "settings.invoicing.lateFeeEnabled" }))
}

function getSaveButton(): HTMLElement {
  return screen.getByRole("button", { name: "settings.invoicing.save" })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.saveInvoicingSettings.mockResolvedValue({ data: { settings } })
})

afterEach(cleanup)

test("saves a percentage when a malformed fixed fee was typed before it", async () => {
  renderForm({ ...settings, lateFeePercentage: "" })

  await chooseType("Fixed")
  await replaceValue("settings.invoicing.lateFeeAmount", "10,00")

  expect(await screen.findByText("Enter a valid amount.")).toBeVisible()
  expect(getSaveButton()).toBeDisabled()

  await chooseType("Percentage")
  await replaceValue("settings.invoicing.lateFeePercentage", "5")
  await waitFor(() => expect(getSaveButton()).toBeEnabled())
  await userEvent.click(getSaveButton())

  await waitFor(() =>
    expect(mocks.saveInvoicingSettings).toHaveBeenCalledWith(
      expect.objectContaining({ lateFeeType: "percentage", lateFeePercentage: "5" })
    )
  )
})

test("saves a fixed fee when a percentage out of range was typed before it", async () => {
  renderForm(settings)

  await replaceValue("settings.invoicing.lateFeePercentage", "120")

  expect(getSaveButton()).toBeDisabled()

  await chooseType("Fixed")
  await replaceValue("settings.invoicing.lateFeeAmount", "40")

  await waitFor(() => expect(getSaveButton()).toBeEnabled())
})

test("still says what is wrong with a malformed fee when its type is chosen again", async () => {
  renderForm(settings)

  await chooseType("Fixed")
  await replaceValue("settings.invoicing.lateFeeAmount", "10,00")
  await chooseType("Percentage")
  await chooseType("Fixed")

  expect(await screen.findByText("Enter a valid amount.")).toBeVisible()
  expect(getSaveButton()).toBeDisabled()
})

test("asks for the fee when late fees are switched on without one", async () => {
  renderForm({ ...settings, lateFeeEnabled: false, lateFeePercentage: "" })

  await toggleLateFees()

  expect(await screen.findByText("Enter the fee to charge.")).toBeVisible()
  expect(getSaveButton()).toBeDisabled()

  await toggleLateFees()

  await waitFor(() => expect(screen.queryByText("Enter the fee to charge.")).toBeNull())
})

test("asks for the fee when the type changes to one that has none", async () => {
  renderForm(settings)

  await chooseType("Fixed")

  expect(await screen.findByText("Enter the fee to charge.")).toBeVisible()
  expect(getSaveButton()).toBeDisabled()

  await chooseType("Percentage")
  await replaceValue("settings.invoicing.lateFeePercentage", "5")

  await waitFor(() => expect(getSaveButton()).toBeEnabled())
  expect(screen.queryByText("Enter the fee to charge.")).toBeNull()
})
