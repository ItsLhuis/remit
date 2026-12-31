import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { type ClientFormData } from "../../types"
import { ClientForm } from "../ClientForm"

// Each test renders the whole form and opens the real currency list, one option per currency. That
// takes seconds, and passes the default limit when the full suite keeps the machine busy.
vi.setConfig({ testTimeout: 15_000 })

const mocks = vi.hoisted(() => ({
  updateClient: vi.fn()
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), refresh: vi.fn() })
}))

vi.mock("../../mutations", () => ({
  createClient: vi.fn(),
  updateClient: mocks.updateClient
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } })
}))

const client: ClientFormData = {
  id: "00000000-0000-4000-8000-000000000502",
  name: "Acme Studio",
  email: "billing@example.com",
  phone: "",
  currency: "USD",
  storedCurrency: null,
  locale: "",
  taxId: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "",
  postalCode: "",
  country: "",
  notes: "",
  website: "",
  defaultHourlyRate: ""
}

function getCurrencyControl(): HTMLElement {
  return screen.getByRole("combobox", { name: "clients.fields.currency" })
}

function getRateField(): HTMLElement {
  return screen.getByLabelText("clients.fields.defaultHourlyRate")
}

async function chooseCurrency(code: string): Promise<void> {
  await userEvent.click(getCurrencyControl())
  await userEvent.click(screen.getByRole("option", { name: new RegExp(`^${code}`) }))
}

async function saveNewCity(): Promise<void> {
  await userEvent.type(screen.getByLabelText("clients.fields.city"), "Sofia")
  await userEvent.click(screen.getByRole("button", { name: /clients.form.saveEdit/ }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.updateClient.mockResolvedValue({ data: { client } })
})

afterEach(cleanup)

// The real `CurrencySelect`, because what it shows depends on the code the row holds, which the
// form has to pass on beside the one it fills in.
test("saves the default currency it shows for a client that has none", async () => {
  render(<ClientForm mode="edit" client={client} onSuccess={vi.fn()} />)

  expect(getCurrencyControl()).toHaveTextContent("USD")

  await saveNewCity()

  await waitFor(() => {
    expect(mocks.updateClient).toHaveBeenCalledWith(
      expect.objectContaining({ city: "Sofia", currency: "USD" })
    )
  })
})

test("asks a client that has no currency for one when the default is withdrawn", async () => {
  mocks.updateClient.mockResolvedValueOnce({ error: "BGN is not available" })

  render(<ClientForm mode="edit" client={{ ...client, currency: "BGN" }} onSuccess={vi.fn()} />)

  expect(getCurrencyControl()).toHaveTextContent("common.fields.selectCurrency")

  await saveNewCity()

  expect(await screen.findByRole("alert")).toHaveTextContent("BGN is not available")
  await waitFor(() => {
    expect(getCurrencyControl()).toBeEnabled()
  })

  await chooseCurrency("EUR")
  await userEvent.click(screen.getByRole("button", { name: /clients.form.saveEdit/ }))

  await waitFor(() => {
    expect(mocks.updateClient).toHaveBeenLastCalledWith(
      expect.objectContaining({ city: "Sofia", currency: "EUR" })
    )
  })
})

test("offers a withdrawn currency the client itself holds, also after another is picked", async () => {
  render(
    <ClientForm
      mode="edit"
      client={{ ...client, currency: "BGN", storedCurrency: "BGN" }}
      onSuccess={vi.fn()}
    />
  )

  expect(getCurrencyControl()).toHaveTextContent("BGN")

  await chooseCurrency("EUR")
  expect(getCurrencyControl()).toHaveTextContent("EUR")

  await chooseCurrency("BGN")
  await saveNewCity()

  await waitFor(() => {
    expect(mocks.updateClient).toHaveBeenCalledWith(
      expect.objectContaining({ city: "Sofia", currency: "BGN" })
    )
  })
})

test("refuses a rate with more decimals than its currency", async () => {
  render(<ClientForm mode="edit" client={client} />)

  await userEvent.click(getRateField())
  await userEvent.paste("12.345")

  expect(await screen.findByText("Amounts in USD can have at most 2 decimals")).toBeInTheDocument()
  expect(getRateField()).toBeInvalid()
  expect(screen.getByRole("button", { name: /clients.form.saveEdit/ })).toBeDisabled()
})

test("checks the rate again when the currency changes and leaves it as typed", async () => {
  render(<ClientForm mode="edit" client={{ ...client, defaultHourlyRate: "85.50" }} />)

  await chooseCurrency("JPY")

  expect(await screen.findByText("Amounts in JPY cannot have decimals")).toBeInTheDocument()
  expect(getRateField()).toHaveValue("85.50")

  await chooseCurrency("EUR")

  await waitFor(() => expect(getRateField()).toBeValid())
  expect(getRateField()).toHaveValue("85.50")
})
