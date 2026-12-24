import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { TooltipProvider } from "@/components/ui"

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
  lineItems: [
    line,
    {
      ...line,
      quantity: "1.234567",
      unitPrice: "95",
      discountType: "fixed",
      discountPercentage: null,
      discountAmountCents: 500
    }
  ],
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
function renderForm() {
  return render(
    <TooltipProvider>
      <RecurringInvoiceForm data={data} />
    </TooltipProvider>
  )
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
