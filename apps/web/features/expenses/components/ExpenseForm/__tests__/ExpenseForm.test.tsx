import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { type ExpenseFormData } from "../../../types"
import { ExpenseForm } from "../ExpenseForm"

const mocks = vi.hoisted(() => ({
  updateExpense: vi.fn()
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), refresh: vi.fn() })
}))

vi.mock("../../../mutations", () => ({
  createExpense: vi.fn(),
  updateExpense: mocks.updateExpense
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } })
}))

const expense: ExpenseFormData = {
  id: "00000000-0000-4000-8000-000000000c21",
  projectId: "",
  clientId: "",
  spentAt: "2026-08-06",
  amount: "120.50",
  currency: "EUR",
  category: "Travel",
  description: "Train to client site",
  rebillable: false,
  markupPercentage: "",
  receipt: null
}

const options = {
  projectOptions: [],
  clientOptions: [],
  categoryOptions: ["Travel"],
  defaultCurrency: "EUR"
}

function getAmount(): HTMLElement {
  return screen.getByLabelText("expenses.fields.amount")
}

async function replaceAmount(value: string): Promise<void> {
  await userEvent.clear(getAmount())
  await userEvent.click(getAmount())
  await userEvent.paste(value)
}

async function chooseCurrency(code: string): Promise<void> {
  await userEvent.click(screen.getByRole("combobox", { name: "expenses.fields.currency" }))
  await userEvent.click(screen.getByRole("option", { name: new RegExp(`^${code}`) }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.updateExpense.mockResolvedValue({ data: { expense } })
})

afterEach(cleanup)

test.each([
  { amount: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
  { amount: "90071992547409.93", message: "This amount is too large" }
])("refuses an amount of $amount on its field", async ({ amount, message }) => {
  render(<ExpenseForm mode="edit" expense={expense} {...options} />)

  await replaceAmount(amount)

  expect(await screen.findByText(message)).toBeInTheDocument()
  expect(getAmount()).toBeInvalid()
  expect(screen.getByRole("button", { name: /expenses.form.saveEdit/ })).toBeDisabled()
})

test("checks the amount again when the currency changes and leaves it as typed", async () => {
  render(<ExpenseForm mode="edit" expense={expense} {...options} />)

  await chooseCurrency("JPY")

  expect(await screen.findByText("Amounts in JPY cannot have decimals")).toBeInTheDocument()
  expect(getAmount()).toHaveValue("120.50")

  await chooseCurrency("USD")

  await waitFor(() => expect(getAmount()).toBeValid())

  await userEvent.click(screen.getByRole("button", { name: /expenses.form.saveEdit/ }))

  await waitFor(() => {
    expect(mocks.updateExpense).toHaveBeenCalledWith(
      expect.objectContaining({ currency: "USD", amount: "120.50" })
    )
  })
})

test("asks for no amount before it is reached when the currency is chosen first", async () => {
  render(<ExpenseForm mode="create" {...options} />)

  await chooseCurrency("JPY")
  await userEvent.type(screen.getByLabelText("expenses.fields.description"), "Train")

  expect(getAmount()).toBeValid()
})

test("keeps the withdrawn currency of an expense on offer after another is picked", async () => {
  render(<ExpenseForm mode="edit" expense={{ ...expense, currency: "BGN" }} {...options} />)

  await chooseCurrency("EUR")
  await chooseCurrency("BGN")

  expect(screen.getByRole("combobox", { name: "expenses.fields.currency" })).toHaveTextContent(
    "BGN"
  )
})
