import { describe, expect, test } from "vitest"

import {
  createProposalSchema,
  proposalFormSchema,
  updateProposalSchema,
  type ProposalFormInputValues
} from "../schemas"

const PROJECT_ID = "00000000-0000-4000-8000-000000000001"
const PROPOSAL_ID = "00000000-0000-4000-8000-000000000002"
const TAX_RATE_ID = "00000000-0000-4000-8000-000000000003"

// What ProposalForm holds in its controls, empty optional selects included: the `templateId` and
// `validUntil` empty strings are the path the transform turns into `null`, which is exactly what a
// re-parse built from the string-input shape rejects.
const formInput: ProposalFormInputValues = {
  projectId: PROJECT_ID,
  clientId: "",
  currency: "eur",
  templateId: "",
  validUntil: "",
  notes: "",
  discountKind: "percentage",
  discountPercentage: "10",
  discountAmount: "",
  lineItems: [
    {
      description: "Discovery",
      unit: "hour",
      quantity: "1.5",
      unitPrice: "100.00",
      discountKind: "fixed",
      discountPercentage: "",
      discountAmount: "5.00",
      taxRateId: TAX_RATE_ID
    }
  ]
}

// ProposalForm resolves with `raw: true`, so these are the values that travel to the server action.
// Without it the form would send the schema's transformed dates and nulls, and every one of
// these re-parses would fail with "expected string, received null".
test("accepts the values ProposalForm submits when creating", () => {
  const result = createProposalSchema.safeParse({ ...formInput, projectId: PROJECT_ID })

  expect(result.success).toBe(true)
})

test("accepts the values ProposalForm submits when editing", () => {
  const result = updateProposalSchema.safeParse({ ...formInput, id: PROPOSAL_ID })

  expect(result.success).toBe(true)
})

test("parses an empty optional select to null rather than rejecting it", () => {
  const result = proposalFormSchema.safeParse(formInput)

  expect(result).toEqual({
    success: true,
    data: expect.objectContaining({ templateId: null, validUntil: null })
  })
})

test.each(["ZZZ", "XAU", ""])("refuses the currency %j, which has no minor unit", (currency) => {
  const result = proposalFormSchema.safeParse({ ...formInput, currency })

  expect(result.error?.issues.map(({ message }) => message)).toEqual(["Select a currency."])
})

test("accepts a withdrawn currency, which only the action can judge", () => {
  expect(proposalFormSchema.safeParse({ ...formInput, currency: "BGN" }).success).toBe(true)
})

test("gives quantities and percentages back as decimal text without trailing zeros", () => {
  const [lineItem] = formInput.lineItems

  const result = proposalFormSchema.safeParse({
    ...formInput,
    discountPercentage: "9.975000",
    lineItems: [
      { ...lineItem, quantity: " 2.00 " },
      {
        ...lineItem,
        quantity: "1.234567",
        discountKind: "percentage",
        discountPercentage: "100.00"
      }
    ]
  })

  expect(result.data?.discountPercentage).toBe("9.975")
  expect(result.data?.lineItems.map(({ quantity }) => quantity)).toEqual(["2", "1.234567"])
  expect(result.data?.lineItems.map(({ discountPercentage }) => discountPercentage)).toEqual([
    null,
    "100"
  ])
})

test.each(["", "0", "0.00", "-1", "1.", "1.2345678", "100000000000000", "1,5", "1e3"])(
  "refuses the quantity %j",
  (quantity) => {
    const result = proposalFormSchema.safeParse({
      ...formInput,
      lineItems: [{ ...formInput.lineItems[0], quantity }]
    })

    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      "Enter a quantity greater than zero with at most 14 digits before the decimal point and 6 after it."
    ])
  }
)

test("gives unit prices back as decimal text without trailing zeros", () => {
  const [lineItem] = formInput.lineItems

  const result = proposalFormSchema.safeParse({
    ...formInput,
    lineItems: ["95.00", " 0.0042 ", "0", "999999999999999999.9999999999"].map((unitPrice) => ({
      ...lineItem,
      unitPrice
    }))
  })

  expect(result.data?.lineItems.map(({ unitPrice }) => unitPrice)).toEqual([
    "95",
    "0.0042",
    "0",
    "999999999999999999.9999999999"
  ])
})

test.each(["-1", "12.", "0.00000000001", "1000000000000000000", "1,5", "1e3"])(
  "refuses the unit price %j",
  (unitPrice) => {
    const result = proposalFormSchema.safeParse({
      ...formInput,
      lineItems: [{ ...formInput.lineItems[0], unitPrice }]
    })

    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      "Enter a unit price of zero or more with at most 18 digits before the decimal point and 10 after it."
    ])
  }
)

test.each(["-5", "100.000001", "7.", "9.1234567", "abc"])(
  "refuses the discount percentage %j",
  (discountPercentage) => {
    const result = proposalFormSchema.safeParse({ ...formInput, discountPercentage })

    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      "Enter a percentage between 0 and 100 with at most 6 decimals."
    ])
  }
)

describe("a fixed discount", () => {
  const [lineItem] = formInput.lineItems

  function parseDiscounts(currency: string, discountAmount: string) {
    return proposalFormSchema.safeParse({
      ...formInput,
      currency,
      discountKind: "fixed",
      discountPercentage: "",
      discountAmount,
      lineItems: [{ ...lineItem, discountKind: "fixed", discountAmount }]
    })
  }

  function listIssues(currency: string, discountAmount: string) {
    return parseDiscounts(currency, discountAmount).error?.issues.map(({ path, message }) => ({
      path: path.join("."),
      message
    }))
  }

  test.each([
    { currency: "EUR", typed: " 12.30 ", amount: "12.30" },
    { currency: "JPY", typed: "500", amount: "500" },
    { currency: "KWD", typed: "1.250", amount: "1.250" }
  ])("stays the text that was typed for $typed $currency", ({ currency, typed, amount }) => {
    const result = parseDiscounts(currency, typed)

    expect(result.data?.discountAmount).toBe(amount)
    expect(result.data?.lineItems[0]?.discountAmount).toBe(amount)
  })

  test("is null when it was left empty", () => {
    expect(proposalFormSchema.parse(formInput).discountAmount).toBeNull()
  })

  test.each([
    { currency: "EUR", typed: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "eur", typed: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "JPY", typed: "500.5", message: "Amounts in JPY cannot have decimals" },
    { currency: "JPY", typed: "500.00", message: "Amounts in JPY cannot have decimals" },
    { currency: "EUR", typed: "90071992547409.92", message: "This amount is too large" },
    { currency: "EUR", typed: "-5", message: "Enter a valid amount such as 1500." },
    { currency: "EUR", typed: "1,5", message: "Enter a valid amount such as 1500." }
  ])("is refused once on each field for $typed $currency", ({ currency, typed, message }) => {
    const issues = listIssues(currency, typed)

    expect(issues).toHaveLength(2)
    expect(issues).toEqual(
      expect.arrayContaining([
        { path: "discountAmount", message },
        { path: "lineItems.0.discountAmount", message }
      ])
    )
  })

  test("is judged only once the currency can be", () => {
    expect(listIssues("ZZZ", "12.345")?.map(({ path }) => path)).toEqual(["currency"])
  })
})

// Only the value of the chosen kind is on screen, so a message on another one would leave nothing
// to correct.
describe("a discount value left behind by another kind", () => {
  const [lineItem] = formInput.lineItems

  test.each([
    { discountKind: "none", discountPercentage: "", discountAmount: "10,00" },
    { discountKind: "none", discountPercentage: "", discountAmount: "12.345" },
    { discountKind: "none", discountPercentage: "200", discountAmount: "" },
    { discountKind: "percentage", discountPercentage: "10", discountAmount: "10,00" },
    { discountKind: "fixed", discountPercentage: "abc", discountAmount: "5.00" }
  ] as const)("is not checked in %j", (discount) => {
    const result = proposalFormSchema.safeParse({
      ...formInput,
      ...discount,
      lineItems: [{ ...lineItem, ...discount }]
    })

    expect(result.error?.issues).toBeUndefined()
  })
})
