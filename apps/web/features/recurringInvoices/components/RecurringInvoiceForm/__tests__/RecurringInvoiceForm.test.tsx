import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { TooltipProvider } from "@/components/ui"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { type RecurringInvoiceDetail, type RecurringInvoiceEditorData } from "../../../types"
import { RecurringInvoiceForm } from "../RecurringInvoiceForm"

const mocks = vi.hoisted(() => ({
  createRecurringInvoice: vi.fn(),
  push: vi.fn(),
  updateRecurringInvoice: vi.fn()
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: mocks.push, refresh: vi.fn() })
}))

vi.mock("../../../mutations", () => ({
  createRecurringInvoice: mocks.createRecurringInvoice,
  updateRecurringInvoice: mocks.updateRecurringInvoice
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: {},
    ready: true,
    locales: {}
  })
}))

const line = {
  description: "Requests",
  unit: "request",
  quantity: "12345",
  unitPrice: "0.0042",
  taxRateId: null,
  taxPercentage: "0",
  discountType: "percentage",
  discountPercentage: "7.5",
  discountAmountCents: null
} as const

const fixedLine = {
  ...line,
  quantity: "1.234567",
  unitPrice: "95",
  discountType: "fixed",
  discountPercentage: null,
  discountAmountCents: 500
} as const

const schedule: RecurringInvoiceDetail = {
  id: "00000000-0000-4000-8000-000000000a11",
  name: "Metered usage",
  clientId: "00000000-0000-4000-8000-000000000a12",
  clientName: "Northwind Traders",
  projectId: null,
  projectName: null,
  templateId: null,
  status: "active",
  cadence: "monthly",
  cadenceDay: 15,
  nextRunAt: new Date("2026-11-15T00:00:00.000Z"),
  lastRunAt: null,
  endAfterCount: null,
  endByDate: null,
  occurrencesGenerated: 3,
  autoSend: true,
  currency: "EUR",
  includedHours: null,
  overageRateCents: null,
  notes: "",
  lineItems: [line, fixedLine],
  invoices: []
}

const data: RecurringInvoiceEditorData = {
  schedule,
  clientOptions: [{ id: schedule.clientId, name: schedule.clientName, currency: "EUR" }],
  projectOptions: [],
  templateOptions: [],
  taxRateOptions: [],
  defaults: { defaultCurrency: "EUR", defaultLocale: "en", defaultTimezone: "UTC" }
}

// IconButton renders a Radix Tooltip, which throws outside a provider the app supplies globally.
function renderForm(overrides?: Partial<RecurringInvoiceDetail>) {
  return render(
    <TooltipProvider>
      <RecurringInvoiceForm data={{ ...data, schedule: { ...schedule, ...overrides } }} />
    </TooltipProvider>
  )
}

function getAmounts(): HTMLElement[] {
  return [
    screen.getByLabelText("recurringInvoices.fields.overageRate"),
    screen.getByLabelText("invoices.fields.discountAmount")
  ]
}

async function chooseCurrency(code: string): Promise<void> {
  await userEvent.click(screen.getByRole("combobox", { name: "recurringInvoices.fields.currency" }))
  await userEvent.click(screen.getByRole("option", { name: new RegExp(`^${code}`) }))
}

function getKind(): HTMLElement {
  return screen.getByRole("combobox", { name: "invoices.lineItems.discountColumn" })
}

async function chooseKind(kind: string): Promise<void> {
  await userEvent.click(getKind())
  await userEvent.click(screen.getByRole("option", { name: `invoices.discount.${kind}` }))
}

beforeEach(() => {
  vi.clearAllMocks()

  mocks.updateRecurringInvoice.mockResolvedValue({ data: { id: schedule.id } })
})

afterEach(cleanup)

test("submits the numbers of the lines as they are stored when only the name changes", async () => {
  const user = userEvent.setup()

  renderForm()

  const prices = screen.getAllByLabelText("invoices.lineItems.unitPriceColumn")

  expect(prices.map((price) => price.getAttribute("value"))).toEqual(["0.0042", "95.00"])

  await user.type(screen.getByLabelText("recurringInvoices.fields.name"), " 2027")
  await user.click(screen.getByRole("button", { name: /recurringInvoices.form.submitEdit/ }))

  await waitFor(() => expect(mocks.push).toHaveBeenCalled())

  expect(mocks.updateRecurringInvoice).toHaveBeenCalledWith(
    expect.objectContaining({
      id: schedule.id,
      name: "Metered usage 2027",
      lineItems: [
        expect.objectContaining({
          quantity: "12345",
          unitPrice: "0.0042",
          discountPercentage: "7.5",
          discountAmount: ""
        }),
        expect.objectContaining({
          quantity: "1.234567",
          unitPrice: "95.00",
          discountPercentage: "",
          discountAmount: "5.00"
        })
      ]
    })
  )
})

test("shows why a schedule was refused and stays on the form", async () => {
  const user = userEvent.setup()

  mocks.updateRecurringInvoice.mockResolvedValue({ error: "The amounts are too large" })

  renderForm()

  await user.type(screen.getByLabelText("recurringInvoices.fields.name"), " 2027")
  await user.click(screen.getByRole("button", { name: /recurringInvoices.form.submitEdit/ }))

  expect(await screen.findByText("The amounts are too large")).toBeInTheDocument()
  expect(mocks.push).not.toHaveBeenCalled()
})

test("shows the amounts of a schedule with the decimals of its currency", () => {
  renderForm({
    currency: "JPY",
    includedHours: 10,
    overageRateCents: toStoredAmount("8500", "JPY"),
    lineItems: [
      {
        ...line,
        discountType: "fixed",
        discountPercentage: null,
        discountAmountCents: toStoredAmount("500", "JPY")
      }
    ]
  })

  expect(getAmounts().map((field) => field.getAttribute("value"))).toEqual(["8500", "500"])
})

test("refuses amounts with more decimals than their currency", async () => {
  const user = userEvent.setup()

  renderForm({ includedHours: 10, overageRateCents: 8500 })

  for (const field of getAmounts()) {
    await user.clear(field)
    await user.click(field)
    await user.paste("12.345")
  }

  expect(await screen.findAllByText("Amounts in EUR can have at most 2 decimals")).toHaveLength(2)
  expect(screen.getByRole("button", { name: /recurringInvoices.form.submitEdit/ })).toBeDisabled()
})

test("checks the amounts again when the currency changes and leaves them as typed", async () => {
  renderForm({ includedHours: 10, overageRateCents: 8500 })

  await chooseCurrency("JPY")

  expect(await screen.findAllByText("Amounts in JPY cannot have decimals")).toHaveLength(2)

  await chooseCurrency("USD")

  await waitFor(() => {
    expect(screen.queryByText("Amounts in JPY cannot have decimals")).not.toBeInTheDocument()
  })
  expect(getAmounts().map((field) => field.getAttribute("value"))).toEqual(["85.00", "5.00"])
})

// The field is off screen while the currency changes, so it learns what that did only on its
// return.
test("says why a discount cannot be saved when its kind is chosen again", async () => {
  renderForm({ lineItems: [fixedLine] })

  await chooseKind("none")
  await chooseCurrency("JPY")
  await chooseKind("fixed")

  expect(await screen.findByText("Amounts in JPY cannot have decimals")).toBeInTheDocument()
  expect(screen.getByLabelText("invoices.fields.discountAmount")).toBeInvalid()
  expect(screen.getByRole("button", { name: /recurringInvoices.form.submitEdit/ })).toBeDisabled()
})

test("can be saved when a malformed discount gives way to none", async () => {
  renderForm({ lineItems: [fixedLine] })

  const discount = screen.getByLabelText("invoices.fields.discountAmount")

  await userEvent.clear(discount)
  await userEvent.click(discount)
  await userEvent.paste("10,00")

  expect(await screen.findByText("Amount is not valid")).toBeInTheDocument()

  await chooseKind("none")

  await waitFor(() => {
    expect(screen.getByRole("button", { name: /recurringInvoices.form.submitEdit/ })).toBeEnabled()
  })
})

test("keeps the withdrawn currency of a schedule on offer after another is picked", async () => {
  renderForm({ currency: "BGN" })

  await chooseCurrency("EUR")
  await chooseCurrency("BGN")

  expect(
    screen.getByRole("combobox", { name: "recurringInvoices.fields.currency" })
  ).toHaveTextContent("BGN")
})
