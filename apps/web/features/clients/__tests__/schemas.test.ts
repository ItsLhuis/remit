import { expect, test } from "vitest"

import {
  clientFormSchema,
  createClientSchema,
  updateClientSchema,
  type ClientFormInputValues
} from "../schemas"

const CLIENT_ID = "00000000-0000-4000-8000-000000000001"

const formInput: ClientFormInputValues = {
  name: "Acme",
  email: "billing@acme.test",
  phone: "",
  currency: "eur",
  locale: "",
  taxId: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "",
  postalCode: "",
  country: "pt",
  notes: "",
  website: "",
  defaultHourlyRate: ""
}

// ClientForm resolves without `raw`, so what travels to the server action is the schema's output,
// and createClientSchema is that same schema re-run over it. The round trip only holds because
// every transform here is idempotent — uppercasing an already-uppercase code. Adding a widening
// transform (a string to cents, a string to a Date) breaks this test rather than the running form.
test("accepts the values ClientForm submits when creating", () => {
  const parsed = clientFormSchema.parse(formInput)

  expect(createClientSchema.safeParse(parsed).success).toBe(true)
})

test("accepts the values ClientForm submits when editing", () => {
  const parsed = clientFormSchema.parse(formInput)

  expect(updateClientSchema.safeParse({ ...parsed, id: CLIENT_ID }).success).toBe(true)
})

test("normalises currency and country to upper case", () => {
  const result = clientFormSchema.safeParse(formInput)

  expect(result).toEqual({
    success: true,
    data: expect.objectContaining({ currency: "EUR", country: "PT" })
  })
})

test.each(["ZZZ", "XAU", ""])("refuses the currency %j, which has no minor unit", (currency) => {
  const result = clientFormSchema.safeParse({ ...formInput, currency })

  expect(result.error?.issues.map(({ message }) => message)).toEqual([
    "Select a valid ISO 4217 currency."
  ])
})

test("accepts a withdrawn currency, which only the action can judge", () => {
  expect(clientFormSchema.safeParse({ ...formInput, currency: "BGN" }).success).toBe(true)
})

test.each([
  { currency: "EUR", typed: " 85.50 ", rate: "85.50" },
  { currency: "JPY", typed: "500", rate: "500" },
  { currency: "KWD", typed: "1.250", rate: "1.250" },
  { currency: "EUR", typed: "", rate: "" }
])("keeps the rate $typed $currency as the text that was typed", ({ currency, typed, rate }) => {
  const result = clientFormSchema.parse({ ...formInput, currency, defaultHourlyRate: typed })

  expect(result.defaultHourlyRate).toBe(rate)
})

test.each([
  { currency: "EUR", rate: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
  { currency: "JPY", rate: "500.5", message: "Amounts in JPY cannot have decimals" },
  { currency: "JPY", rate: "500.00", message: "Amounts in JPY cannot have decimals" },
  { currency: "EUR", rate: "90071992547409.92", message: "This amount is too large" },
  { currency: "EUR", rate: "-5", message: "Enter a valid hourly rate." }
])("refuses the rate $rate $currency on its field", ({ currency, rate, message }) => {
  const input = { ...formInput, currency, defaultHourlyRate: rate }

  const created = createClientSchema.safeParse(input)
  const updated = updateClientSchema.safeParse({ ...input, id: CLIENT_ID })

  for (const result of [created, updated]) {
    expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
      [["defaultHourlyRate"], message]
    ])
  }
})

test("judges the rate only once the currency can be", () => {
  const result = clientFormSchema.safeParse({
    ...formInput,
    currency: "ZZZ",
    defaultHourlyRate: "12.345"
  })

  expect(result.error?.issues.map(({ path }) => path)).toEqual([["currency"]])
})
