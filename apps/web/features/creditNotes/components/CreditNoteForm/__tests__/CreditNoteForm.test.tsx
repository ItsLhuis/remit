import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { TooltipProvider } from "@/components/ui"

import { type CreditNoteEditorData } from "../../../types"
import { CreditNoteForm } from "../CreditNoteForm"

const mocks = vi.hoisted(() => ({
  createCreditNote: vi.fn(),
  push: vi.fn()
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: mocks.push, refresh: vi.fn() })
}))

vi.mock("../../../mutations", () => ({
  createCreditNote: mocks.createCreditNote
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } })
}))

const editor: CreditNoteEditorData = {
  invoiceId: "00000000-0000-4000-8000-000000000e31",
  invoiceNumber: "INV-0001",
  projectId: null,
  clientName: "Acme",
  currency: "EUR",
  invoiceTotalCents: 100_000,
  creditedCents: 0,
  outstandingCents: 100_000,
  taxRates: [],
  defaults: { defaultCurrency: "EUR", defaultLocale: "en", defaultTimezone: "UTC" }
}

function getSave(): HTMLElement {
  return screen.getByRole("button", { name: /creditNotes.form.saveCreate/ })
}

function getDiscount(): HTMLElement {
  return screen.getByRole("textbox", { name: "creditNotes.lineItems.discountColumn" })
}

async function fill(field: HTMLElement, value: string): Promise<void> {
  await userEvent.clear(field)
  await userEvent.click(field)
  await userEvent.paste(value)
}

async function chooseKind(kind: string): Promise<void> {
  await userEvent.click(
    screen.getByRole("combobox", { name: "creditNotes.lineItems.discountColumn" })
  )
  await userEvent.click(screen.getByRole("option", { name: `creditNotes.discount.${kind}` }))
}

// IconButton renders a Radix Tooltip, which throws outside a provider the app supplies globally.
async function renderPricedForm(): Promise<void> {
  render(
    <TooltipProvider>
      <CreditNoteForm editor={editor} />
    </TooltipProvider>
  )

  await fill(screen.getByLabelText("creditNotes.lineItems.descriptionColumn"), "Cancelled sprint")
  await fill(screen.getByLabelText("creditNotes.lineItems.unitPriceColumn"), "100.00")
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createCreditNote.mockResolvedValue({ error: "Amounts in EUR can have at most 2 decimals" })
})

afterEach(cleanup)

// The form knows how the amount must look, and only the action knows what the invoice can store.
test("shows why the action refused an amount and stays on the form", async () => {
  await renderPricedForm()
  await chooseKind("fixed")
  await fill(getDiscount(), "12.345")
  await userEvent.click(getSave())

  expect(await screen.findByText("Amounts in EUR can have at most 2 decimals")).toBeInTheDocument()
  expect(getDiscount()).toHaveValue("12.345")
  expect(mocks.push).not.toHaveBeenCalled()
})

test("can be saved when a malformed discount gives way to none, and refuses it on its return", async () => {
  await renderPricedForm()
  await chooseKind("fixed")
  await fill(getDiscount(), "10,00")

  expect(await screen.findByText("Enter a valid amount")).toBeInTheDocument()
  expect(getSave()).toBeDisabled()

  await chooseKind("none")
  await waitFor(() => expect(getSave()).toBeEnabled())
  await userEvent.click(getSave())
  await waitFor(() => expect(mocks.createCreditNote).toHaveBeenCalledTimes(1))

  await chooseKind("fixed")

  expect(await screen.findByText("Enter a valid amount")).toBeInTheDocument()
  expect(getSave()).toBeDisabled()
})
