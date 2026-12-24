import { describe, expect, test } from "vitest"

import {
  createRecurringInvoiceSchema,
  recurringInvoiceBlueprintSchema,
  recurringInvoiceFormSchema,
  type RecurringInvoiceFormInputValues
} from "../schemas"

const CLIENT_ID = "00000000-0000-4000-8000-000000000201"
const TAX_RATE_ID = "00000000-0000-4000-8000-000000000202"

// What RecurringInvoiceForm holds in its controls: every value a string, empty optional selects
// included. The empty `projectId` is the path the transform turns into `null`.
const formInput: RecurringInvoiceFormInputValues = {
  name: "Monthly retainer",
  clientId: CLIENT_ID,
  projectId: "",
  templateId: "",
  cadence: "monthly",
  cadenceDay: "5",
  nextRunAt: "2026-09-05",
  endCondition: "never",
  endAfterCount: "",
  endByDate: "",
  autoSend: false,
  currency: "eur",
  includedHours: "",
  overageRate: "",
  notes: "",
  lineItems: [
    {
      description: "Retainer",
      unit: "",
      quantity: "1",
      unitPrice: "1500.00",
      taxRateId: TAX_RATE_ID,
      discountKind: "none",
      discountPercentage: "",
      discountAmount: ""
    }
  ]
}

// The form resolves with `raw: true`, so these are the values that travel to the server action.
// Without it the form would send the schema's transformed numbers and Dates, and this re-parse would
// fail with "expected string, received number".
test("accepts the values RecurringInvoiceForm submits", () => {
  const result = createRecurringInvoiceSchema.safeParse(formInput)

  expect(result.success).toBe(true)
})

test("transforms the string inputs into numbers and dates", () => {
  const result = createRecurringInvoiceSchema.parse(formInput)

  expect(result.cadenceDay).toBe(5)
  expect(result.currency).toBe("EUR")
  expect(result.nextRunAt.toISOString()).toBe("2026-09-05T00:00:00.000Z")
})

test("parses empty optional selects to null rather than rejecting them", () => {
  const result = recurringInvoiceFormSchema.parse(formInput)

  expect(result.projectId).toBeNull()
  expect(result.templateId).toBeNull()
  expect(result.includedHours).toBeNull()
  expect(result.overageRate).toBeNull()
})

// Exactly what an invoice accepts, because each line is copied onto one.
describe("line decimals", () => {
  const [lineItem] = formInput.lineItems

  function parseLine(overrides: Partial<RecurringInvoiceFormInputValues["lineItems"][number]>) {
    return recurringInvoiceFormSchema.safeParse({
      ...formInput,
      lineItems: [{ ...lineItem, ...overrides }]
    })
  }

  test.each([
    { typed: " 2.00 ", quantity: "2" },
    { typed: "1.234567", quantity: "1.234567" },
    { typed: "99999999999999.999999", quantity: "99999999999999.999999" }
  ])("gives the quantity $typed back as $quantity", ({ typed, quantity }) => {
    expect(parseLine({ quantity: typed }).data?.lineItems).toEqual([
      expect.objectContaining({ quantity })
    ])
  })

  test.each([
    { typed: "1500.00", unitPrice: "1500" },
    { typed: " 0.0042 ", unitPrice: "0.0042" },
    { typed: "0", unitPrice: "0" },
    { typed: "999999999999999999.9999999999", unitPrice: "999999999999999999.9999999999" }
  ])("gives the unit price $typed back as $unitPrice", ({ typed, unitPrice }) => {
    expect(parseLine({ unitPrice: typed }).data?.lineItems).toEqual([
      expect.objectContaining({ unitPrice })
    ])
  })

  test.each([
    { typed: "9.975000", discountPercentage: "9.975" },
    { typed: "100.00", discountPercentage: "100" }
  ])("gives the discount $typed % back as $discountPercentage", (sample) => {
    const result = parseLine({ discountKind: "percentage", discountPercentage: sample.typed })

    expect(result.data?.lineItems).toEqual([
      expect.objectContaining({ discountPercentage: sample.discountPercentage })
    ])
  })

  test.each(["", "0", "0.00", "-1", "1.", "1.2345678", "100000000000000", "1,5", "1e3"])(
    "refuses the quantity %j",
    (quantity) => {
      expect(parseLine({ quantity }).error?.issues.map(({ message }) => message)).toEqual([
        "Quantity must be a positive number with at most 14 digits before the decimal point and 6 after it"
      ])
    }
  )

  test.each(["-1", "12.", "0.00000000001", "1000000000000000000", "1,5", "1e3"])(
    "refuses the unit price %j",
    (unitPrice) => {
      expect(parseLine({ unitPrice }).error?.issues.map(({ message }) => message)).toEqual([
        "Unit price must be zero or more with at most 18 digits before the decimal point and 10 after it"
      ])
    }
  )

  test.each(["-1", "100.000001", "9.1234567", "1,5"])(
    "refuses the discount percentage %j",
    (discountPercentage) => {
      const result = parseLine({ discountKind: "percentage", discountPercentage })

      expect(result.error?.issues.map(({ message }) => message)).toEqual([
        "Enter a percentage between 0 and 100 with at most 6 decimals"
      ])
    }
  )

  // Saved, such a line would bill every invoice of the schedule at its full price.
  test.each([
    {
      discount: { discountKind: "percentage", discountAmount: "5.00" },
      path: "lineItems.0.discountPercentage",
      message: "Discount percentage is required"
    },
    {
      discount: { discountKind: "fixed", discountPercentage: "10" },
      path: "lineItems.0.discountAmount",
      message: "Discount amount is required"
    }
  ] as const)("refuses $discount, which has no value", ({ discount, path, message }) => {
    const issues = parseLine(discount).error?.issues

    expect(
      issues?.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
    ).toEqual([{ path, message }])
  })

  // Only the value of the chosen kind is on screen, so a message on another one would leave nothing
  // to correct.
  test.each([
    { discountKind: "none", discountAmount: "10,00" },
    { discountKind: "none", discountAmount: "12.345" },
    { discountKind: "none", discountPercentage: "200" },
    { discountKind: "percentage", discountPercentage: "10", discountAmount: "10,00" },
    { discountKind: "fixed", discountPercentage: "abc", discountAmount: "5.00" }
  ] as const)("does not check the discount value left behind in %j", (discount) => {
    expect(parseLine(discount).error?.issues).toBeUndefined()
  })
})

describe("cadence day", () => {
  test("rejects a weekday above seven for a weekly cadence", () => {
    const result = recurringInvoiceFormSchema.safeParse({
      ...formInput,
      cadence: "weekly",
      cadenceDay: "31"
    })

    expect(result.success).toBe(false)
  })

  test("accepts the same value for a monthly cadence", () => {
    const result = recurringInvoiceFormSchema.safeParse({ ...formInput, cadenceDay: "31" })

    expect(result.success).toBe(true)
  })
})

describe("end condition", () => {
  test("requires a count when the schedule ends after N occurrences", () => {
    const result = recurringInvoiceFormSchema.safeParse({
      ...formInput,
      endCondition: "after_count",
      endAfterCount: ""
    })

    expect(result.success).toBe(false)
  })

  test("requires a date when the schedule ends on a date", () => {
    const result = recurringInvoiceFormSchema.safeParse({
      ...formInput,
      endCondition: "by_date",
      endByDate: ""
    })

    expect(result.success).toBe(false)
  })

  test("rejects an end date before the first run", () => {
    const result = recurringInvoiceFormSchema.safeParse({
      ...formInput,
      endCondition: "by_date",
      endByDate: "2026-08-01"
    })

    expect(result.success).toBe(false)
  })
})

// `chk_recurring_invoices_retainer` permits an included-hours pool with no overage rate, which would
// bill nothing once the pool ran out. The schema is the only thing that forbids the half-configured
// pair, so both directions are pinned here.
describe("retainer pair", () => {
  test.each([
    { includedHours: "10", overageRate: "" },
    { includedHours: "", overageRate: "85.00" }
  ])("rejects the half-configured pair %j", (overrides) => {
    const result = recurringInvoiceFormSchema.safeParse({ ...formInput, ...overrides })

    expect(result.success).toBe(false)
  })

  test("accepts both set together", () => {
    const result = recurringInvoiceFormSchema.safeParse({
      ...formInput,
      includedHours: "10",
      overageRate: "85.00"
    })

    expect(result.success).toBe(true)
  })
})

// `line_items_blueprint` is jsonb with no database-level shape, so this schema is the trust boundary
// every read crosses, and the only limit on the decimals of a line before they reach an invoice.
describe("blueprint", () => {
  const line = {
    description: "Retainer",
    unit: null,
    quantity: "1.234567",
    unitPrice: "0.0042",
    taxRateId: null,
    taxPercentage: "9.975",
    discountType: "percentage",
    discountPercentage: "12.5",
    discountAmountCents: null
  }

  test("accepts a persisted line", () => {
    expect(recurringInvoiceBlueprintSchema.parse([line])).toEqual([line])
  })

  test.each([
    { quantity: 1 },
    { quantity: "0" },
    { quantity: "1.2345678" },
    { unitPrice: 1500 },
    { unitPrice: "-1" },
    { unitPrice: "0.00000000001" },
    { taxPercentage: 23 },
    { taxPercentage: "100.000001" },
    { discountPercentage: 12.5 },
    { discountPercentage: "9.1234567" },
    { discountAmountCents: "500" }
  ])("rejects a line with %j", (overrides) => {
    const result = recurringInvoiceBlueprintSchema.safeParse([{ ...line, ...overrides }])

    expect(result.error?.issues.map(({ path }) => path)).toEqual([[0, Object.keys(overrides)[0]]])
  })

  test("accepts an empty blueprint, which the generation job refuses separately", () => {
    expect(recurringInvoiceBlueprintSchema.safeParse([]).success).toBe(true)
  })
})

describe("currency", () => {
  test.each(["ZZZ", "XAU", ""])("refuses the currency %j, which has no minor unit", (currency) => {
    const result = recurringInvoiceFormSchema.safeParse({ ...formInput, currency })

    expect(result.error?.issues.map(({ message }) => message)).toEqual(["Select a currency"])
  })

  test("accepts a withdrawn currency, which only the action can judge", () => {
    expect(recurringInvoiceFormSchema.safeParse({ ...formInput, currency: "BGN" }).success).toBe(
      true
    )
  })
})

describe("amounts", () => {
  const [lineItem] = formInput.lineItems

  function parseAmounts(currency: string, amount: string) {
    return recurringInvoiceFormSchema.safeParse({
      ...formInput,
      currency,
      includedHours: "10",
      overageRate: amount,
      lineItems: [{ ...lineItem, discountKind: "fixed", discountAmount: amount }]
    })
  }

  function listIssues(currency: string, amount: string) {
    return parseAmounts(currency, amount).error?.issues.map(({ path, message }) => ({
      path: path.join("."),
      message
    }))
  }

  test.each([
    { currency: "EUR", typed: " 85.50 ", amount: "85.50" },
    { currency: "JPY", typed: "500", amount: "500" },
    { currency: "KWD", typed: "1.250", amount: "1.250" }
  ])("stay the text that was typed for $typed $currency", ({ currency, typed, amount }) => {
    const result = parseAmounts(currency, typed)

    expect(result.data?.overageRate).toBe(amount)
    expect(result.data?.lineItems[0]?.discountAmount).toBe(amount)
  })

  // An amount too large to hold gets the message of the invoice it would be billed on, as a schedule
  // whose lines are too large does.
  test.each([
    { currency: "EUR", typed: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "JPY", typed: "500.5", message: "Amounts in JPY cannot have decimals" },
    { currency: "JPY", typed: "500.00", message: "Amounts in JPY cannot have decimals" },
    {
      currency: "EUR",
      typed: "90071992547409.92",
      message: "The amounts on this invoice are too large. Lower a quantity or a price"
    },
    { currency: "EUR", typed: "-5", message: "Amount is not valid" }
  ])("are refused once on each field for $typed $currency", ({ currency, typed, message }) => {
    const issues = listIssues(currency, typed)

    expect(issues).toHaveLength(2)
    expect(issues).toEqual(
      expect.arrayContaining([
        { path: "overageRate", message },
        { path: "lineItems.0.discountAmount", message }
      ])
    )
  })

  test("are judged only once the currency can be", () => {
    expect(listIssues("ZZZ", "12.345")?.map(({ path }) => path)).toEqual(["currency"])
  })
})
