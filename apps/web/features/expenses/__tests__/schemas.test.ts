import { describe, expect, test } from "vitest"

import {
  expenseFormSchema,
  parseExpenseListQuery,
  updateExpenseSchema,
  EXPENSE_RECEIPT_MAX_BYTES,
  type ExpenseFormInputValues
} from "../schemas"

const PROJECT_ID = "00000000-0000-4000-8000-000000000001"
const CLIENT_ID = "00000000-0000-4000-8000-000000000002"

const receipt = {
  objectKey: "expenses/00000000-0000-4000-8000-000000000003.pdf",
  filename: "ticket.pdf",
  mimeType: "application/pdf",
  sizeBytes: 24_000
}

const formInput: ExpenseFormInputValues = {
  projectId: "",
  clientId: "",
  spentAt: "2026-08-06",
  amount: "120.50",
  currency: "eur",
  category: "Travel",
  description: "Train to client site",
  rebillable: false,
  markupPercentage: "",
  receipt: null
}

describe("expenseFormSchema money", () => {
  test("accepts the values ExpenseForm holds", () => {
    const result = expenseFormSchema.safeParse(formInput)

    expect(result.success).toBe(true)
  })

  test.each([
    { currency: "EUR", typed: " 120.50 ", amount: "120.50" },
    { currency: "JPY", typed: "500", amount: "500" },
    { currency: "KWD", typed: "1.250", amount: "1.250" }
  ])("keeps $typed $currency as the text that was typed", ({ currency, typed, amount }) => {
    const result = expenseFormSchema.parse({ ...formInput, currency, amount: typed })

    expect(result.amount).toBe(amount)
  })

  test("keeps a zero amount, which the amount check constraint allows", () => {
    const result = expenseFormSchema.parse({ ...formInput, amount: "0" })

    expect(result.amount).toBe("0")
  })

  test.each([
    { currency: "EUR", amount: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { currency: "JPY", amount: "500.5", message: "Amounts in JPY cannot have decimals" },
    { currency: "JPY", amount: "500.00", message: "Amounts in JPY cannot have decimals" },
    { currency: "EUR", amount: "90071992547409.93", message: "This amount is too large" },
    { currency: "EUR", amount: "-10.00", message: "Enter a valid amount" },
    { currency: "EUR", amount: "1,5", message: "Enter a valid amount" }
  ])("refuses $amount $currency on its field", ({ currency, amount, message }) => {
    const result = expenseFormSchema.safeParse({ ...formInput, currency, amount })

    expect(result.error?.issues.map((issue) => [issue.path, issue.message])).toEqual([
      [["amount"], message]
    ])
  })

  test("asks for an amount that is missing", () => {
    const result = expenseFormSchema.safeParse({ ...formInput, amount: "" })

    expect(result.error?.issues[0]).toMatchObject({ path: ["amount"], message: "Enter an amount" })
  })

  test("judges the amount only once the currency can be", () => {
    const result = expenseFormSchema.safeParse({
      ...formInput,
      currency: "ZZZ",
      amount: "12.345"
    })

    expect(result.error?.issues.map(({ path }) => path)).toEqual([["currency"]])
  })

  test("uppercases the currency code", () => {
    const result = expenseFormSchema.parse(formInput)

    expect(result.currency).toBe("EUR")
  })

  test("rejects a currency that is not three characters", () => {
    const result = expenseFormSchema.safeParse({ ...formInput, currency: "EURO" })

    expect(result.success).toBe(false)
  })
})

describe("expenseFormSchema markup", () => {
  test("accepts no markup on a rebillable expense", () => {
    const result = expenseFormSchema.parse({ ...formInput, rebillable: true })

    expect(result.markupPercentage).toBeNull()
  })

  test("accepts a markup at the lower bound", () => {
    const result = expenseFormSchema.parse({
      ...formInput,
      rebillable: true,
      markupPercentage: "0"
    })

    expect(result.markupPercentage).toBe("0")
  })

  test("keeps the six decimals of a markup and drops its trailing zeros", () => {
    const parse = (markupPercentage: string) =>
      expenseFormSchema.parse({ ...formInput, rebillable: true, markupPercentage }).markupPercentage

    expect(parse("999.999999")).toBe("999.999999")
    expect(parse("12.500000")).toBe("12.5")
  })

  test.each(["1000", "1000.01", "12.3456789", "1e2"])("refuses the markup %j", (markup) => {
    const result = expenseFormSchema.safeParse({
      ...formInput,
      rebillable: true,
      markupPercentage: markup
    })

    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      "Markup must be 0 or more, below 1000, with at most 6 decimals"
    ])
  })

  test("rejects a negative markup", () => {
    const result = expenseFormSchema.safeParse({
      ...formInput,
      rebillable: true,
      markupPercentage: "-5"
    })

    expect(result.success).toBe(false)
  })

  test("rejects a markup on an expense that is not rebillable", () => {
    const result = expenseFormSchema.safeParse({ ...formInput, markupPercentage: "10" })

    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual(["markupPercentage"])
  })
})

describe("expenseFormSchema scope and date", () => {
  test("turns blank project and client ids into no scope", () => {
    const result = expenseFormSchema.parse(formInput)

    expect(result.projectId).toBeNull()
    expect(result.clientId).toBeNull()
  })

  test("keeps a project and client that are both selected", () => {
    const result = expenseFormSchema.parse({
      ...formInput,
      projectId: PROJECT_ID,
      clientId: CLIENT_ID
    })

    expect(result.projectId).toBe(PROJECT_ID)
    expect(result.clientId).toBe(CLIENT_ID)
  })

  test("rejects a project id that is not a uuid", () => {
    const result = expenseFormSchema.safeParse({ ...formInput, projectId: "not-a-uuid" })

    expect(result.success).toBe(false)
  })

  test("pins the spent date to UTC midnight", () => {
    const result = expenseFormSchema.parse(formInput)

    expect(result.spentAt.toISOString()).toBe("2026-08-06T00:00:00.000Z")
  })

  test("rejects a date that carries a time", () => {
    const result = expenseFormSchema.safeParse({ ...formInput, spentAt: "2026-08-06T09:00" })

    expect(result.success).toBe(false)
  })

  test("rejects a missing date", () => {
    const result = expenseFormSchema.safeParse({ ...formInput, spentAt: "" })

    expect(result.success).toBe(false)
  })
})

describe("expenseFormSchema receipt", () => {
  test("accepts a receipt keyed under the expenses prefix", () => {
    const result = expenseFormSchema.safeParse({ ...formInput, receipt })

    expect(result.success).toBe(true)
  })

  test("rejects a receipt pointing outside the expenses prefix", () => {
    const result = expenseFormSchema.safeParse({
      ...formInput,
      receipt: { ...receipt, objectKey: "avatars/someone/secret.png" }
    })

    expect(result.success).toBe(false)
  })

  test("rejects a receipt whose type is not an image or a PDF", () => {
    const result = expenseFormSchema.safeParse({
      ...formInput,
      receipt: { ...receipt, mimeType: "text/html" }
    })

    expect(result.success).toBe(false)
  })

  test("rejects a receipt larger than the upload limit", () => {
    const result = expenseFormSchema.safeParse({
      ...formInput,
      receipt: { ...receipt, sizeBytes: EXPENSE_RECEIPT_MAX_BYTES + 1 }
    })

    expect(result.success).toBe(false)
  })

  test("rejects an empty receipt file", () => {
    const result = expenseFormSchema.safeParse({
      ...formInput,
      receipt: { ...receipt, sizeBytes: 0 }
    })

    expect(result.success).toBe(false)
  })
})

describe("updateExpenseSchema", () => {
  test("requires an expense id", () => {
    const result = updateExpenseSchema.safeParse(formInput)

    expect(result.success).toBe(false)
  })

  test("accepts the form values with a valid id", () => {
    const result = updateExpenseSchema.safeParse({ ...formInput, id: PROJECT_ID })

    expect(result.success).toBe(true)
  })
})

describe("parseExpenseListQuery", () => {
  test("defaults to active expenses newest first when no parameters are given", () => {
    const result = parseExpenseListQuery({})

    expect(result.status).toBe("active")
    expect(result.sort).toEqual([{ id: "spentAt", desc: true }])
  })

  test("reads the comma-separated filter parameters the data table writes", () => {
    const result = parseExpenseListQuery({
      project: `${PROJECT_ID},${CLIENT_ID}`,
      client: CLIENT_ID,
      category: "Travel,Software",
      currency: "EUR",
      rebillable: "rebillable",
      invoiced: "unbilled"
    })

    expect(result.projectIds).toEqual([PROJECT_ID, CLIENT_ID])
    expect(result.clientIds).toEqual([CLIENT_ID])
    expect(result.categories).toEqual(["Travel", "Software"])
    expect(result.currencies).toEqual(["EUR"])
    expect(result.rebillable).toEqual(["rebillable"])
    expect(result.invoiced).toEqual(["unbilled"])
  })

  test("drops a filter value that is not one of its options", () => {
    const result = parseExpenseListQuery({ rebillable: "maybe", invoiced: "someday" })

    expect(result.rebillable).toEqual([])
    expect(result.invoiced).toEqual([])
  })

  test("reads the spent range as epoch milliseconds", () => {
    const from = Date.UTC(2026, 7, 1)
    const to = Date.UTC(2026, 7, 31)

    const result = parseExpenseListQuery({ spentAt: `${from},${to}` })

    expect(result.spentFrom).toEqual(new Date(from))
    expect(result.spentTo).toEqual(new Date(to))
  })

  test("falls back to the defaults when the parameters are malformed", () => {
    const result = parseExpenseListQuery({ status: "nonsense", sort: "not json", page: "-4" })

    expect(result.status).toBe("active")
    expect(result.sort).toEqual([{ id: "spentAt", desc: true }])
    expect(result.page).toBe(1)
  })
})

describe("expenseFormSchema currency", () => {
  test.each(["ZZZ", "XAU", ""])("refuses the currency %j, which has no minor unit", (currency) => {
    const result = expenseFormSchema.safeParse({ ...formInput, currency })

    expect(result.error?.issues.map(({ message }) => message)).toEqual(["Select a currency"])
  })

  test("accepts a withdrawn currency, which only the action can judge", () => {
    expect(expenseFormSchema.safeParse({ ...formInput, currency: "BGN" }).success).toBe(true)
  })
})
