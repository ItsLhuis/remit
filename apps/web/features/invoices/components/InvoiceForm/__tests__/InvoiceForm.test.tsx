import { cleanup, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { TooltipProvider } from "@/components/ui"

import { type InvoiceEditorData, type InvoiceFormData } from "../../../types"
import { InvoiceForm } from "../InvoiceForm"

const mocks = vi.hoisted(() => ({
  updateInvoice: vi.fn()
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), refresh: vi.fn() })
}))

vi.mock("../../../mutations", () => ({
  createInvoice: vi.fn(),
  updateInvoice: mocks.updateInvoice
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } })
}))

const editor: InvoiceEditorData = {
  projectId: "00000000-0000-4000-8000-000000000e01",
  projectName: "Marketing site",
  defaults: {
    defaultCurrency: "EUR",
    defaultLocale: "en",
    defaultTimezone: "UTC",
    paymentTermsDays: 30,
    defaultNotesInvoice: ""
  },
  taxRates: [],
  templates: []
}

const draft: InvoiceFormData = {
  id: "00000000-0000-4000-8000-000000000e02",
  number: "INV-0001",
  status: "draft",
  currency: "EUR",
  templateId: "",
  issueDate: "",
  dueDate: "",
  notes: "",
  discountKind: "fixed",
  discountPercentage: "",
  discountAmount: "10.00",
  lineItems: [
    {
      description: "Discovery",
      unit: "",
      quantity: "1",
      unitPrice: "100.00",
      discountKind: "fixed",
      discountPercentage: "",
      discountAmount: "5.00",
      taxRateId: ""
    }
  ]
}

// IconButton renders a Radix Tooltip, which throws outside a provider the app supplies globally.
function renderForm(invoice: InvoiceFormData): void {
  render(
    <TooltipProvider>
      <InvoiceForm editor={editor} invoice={invoice} />
    </TooltipProvider>
  )
}

function getDocumentDiscount(): HTMLElement {
  return screen.getAllByLabelText("invoices.fields.discountAmount")[0]
}

function getLineDiscount(): HTMLElement {
  return within(screen.getByLabelText("invoices.lineItems.rowLabel")).getByLabelText(
    "invoices.fields.discountAmount"
  )
}

async function replaceValue(field: HTMLElement, value: string): Promise<void> {
  await userEvent.clear(field)
  await userEvent.click(field)
  await userEvent.paste(value)
}

async function chooseCurrency(code: string): Promise<void> {
  await userEvent.click(screen.getByRole("combobox", { name: "invoices.fields.currency" }))
  await userEvent.click(screen.getByRole("option", { name: new RegExp(`^${code}`) }))
}

function getDocumentKind(): HTMLElement {
  return screen.getByRole("combobox", { name: "invoices.fields.discountType" })
}

function getLineKind(): HTMLElement {
  return screen.getByRole("combobox", { name: "invoices.lineItems.discountColumn" })
}

async function chooseKind(field: HTMLElement, kind: string): Promise<void> {
  await userEvent.click(field)
  await userEvent.click(screen.getByRole("option", { name: `invoices.discount.${kind}` }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.updateInvoice.mockResolvedValue({ data: { invoice: draft } })
})

afterEach(cleanup)

test.each([
  { part: "the document", getField: getDocumentDiscount },
  { part: "a line", getField: getLineDiscount }
])("refuses a discount of $part with more decimals than its currency", async ({ getField }) => {
  renderForm(draft)

  await replaceValue(getField(), "12.345")

  expect(await screen.findByText("Amounts in EUR can have at most 2 decimals")).toBeInTheDocument()
  expect(getField()).toBeInvalid()
  expect(screen.getByRole("button", { name: /invoices.form.saveEdit/ })).toBeDisabled()
})

test("checks the discounts again when the currency changes and leaves them as typed", async () => {
  renderForm(draft)

  await chooseCurrency("JPY")

  expect(await screen.findAllByText("Amounts in JPY cannot have decimals")).toHaveLength(2)
  expect(getDocumentDiscount()).toHaveValue("10.00")
  expect(getLineDiscount()).toHaveValue("5.00")

  await chooseCurrency("USD")

  await waitFor(() => {
    expect(screen.queryByText("Amounts in JPY cannot have decimals")).not.toBeInTheDocument()
  })

  await userEvent.click(screen.getByRole("button", { name: /invoices.form.saveEdit/ }))

  await waitFor(() => {
    expect(mocks.updateInvoice).toHaveBeenCalledWith(
      expect.objectContaining({ currency: "USD", discountAmount: "10.00" })
    )
  })
})

test("asks for no discount that is still empty when the currency changes", async () => {
  renderForm({ ...draft, discountAmount: "" })

  await chooseCurrency("JPY")

  expect(await screen.findByText("Amounts in JPY cannot have decimals")).toBeInTheDocument()
  expect(getDocumentDiscount()).toBeValid()
})

// The field is off screen while the currency changes, so it learns what that did only on its
// return.
test.each([
  { part: "the document", getKind: getDocumentKind, getField: getDocumentDiscount },
  { part: "a line", getKind: getLineKind, getField: getLineDiscount }
])(
  "says why the discount of $part cannot be saved when its kind is chosen again",
  async ({ getKind, getField }) => {
    renderForm(draft)

    await chooseKind(getDocumentKind(), "none")
    await chooseKind(getLineKind(), "none")
    await chooseCurrency("JPY")
    await chooseKind(getKind(), "fixed")

    expect(await screen.findByText("Amounts in JPY cannot have decimals")).toBeInTheDocument()
    expect(getField()).toBeInvalid()
    expect(screen.getByRole("button", { name: /invoices.form.saveEdit/ })).toBeDisabled()
  }
)

test.each([
  { part: "the document", getKind: getDocumentKind, getField: getDocumentDiscount },
  { part: "a line", getKind: getLineKind, getField: getLineDiscount }
])(
  "can be saved when a malformed discount of $part gives way to none",
  async ({ getKind, getField }) => {
    renderForm(draft)

    await replaceValue(getField(), "10,00")

    expect(await screen.findByText("Enter a valid amount")).toBeInTheDocument()

    await chooseKind(getKind(), "none")

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /invoices.form.saveEdit/ })).toBeEnabled()
    })
  }
)

test("asks for no discount as soon as its kind is chosen", async () => {
  renderForm({ ...draft, discountKind: "none", discountAmount: "" })

  await chooseKind(getDocumentKind(), "fixed")

  expect(getDocumentDiscount()).toBeValid()
  expect(screen.queryByText("Enter a discount amount")).not.toBeInTheDocument()
})

test("keeps the withdrawn currency of a draft on offer after another is picked", async () => {
  renderForm({ ...draft, currency: "BGN" })

  await chooseCurrency("EUR")
  await chooseCurrency("BGN")

  expect(screen.getByRole("combobox", { name: "invoices.fields.currency" })).toHaveTextContent(
    "BGN"
  )
})
