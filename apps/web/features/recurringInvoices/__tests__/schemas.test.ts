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
// Without it the form would send the schema's transformed cents and Dates, and this re-parse would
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
