import { expect, test } from "vitest"

import {
  createCreditNoteSchema,
  creditNoteFormSchema,
  type CreditNoteFormInputValues
} from "../schemas"

const INVOICE_ID = "00000000-0000-4000-8000-000000000101"
const TAX_RATE_ID = "00000000-0000-4000-8000-000000000102"

// What CreditNoteForm holds in its controls, empty optional select included: the `taxRateId` empty
// string is the path the transform turns into `null`, which is exactly what a re-parse built from
// the string-input shape rejects.
const formInput: CreditNoteFormInputValues = {
  reason: "Cancelled the second sprint",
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

// CreditNoteForm resolves with `raw: true`, so these are the values that travel to the server
// action. Without it the form would send the schema's transformed cents and nulls, and this
// re-parse would fail with "expected string, received number".
test("accepts the values CreditNoteForm submits", () => {
  const result = createCreditNoteSchema.safeParse({ ...formInput, invoiceId: INVOICE_ID })

  expect(result.success).toBe(true)
})

test("parses an empty tax-rate select to null rather than rejecting it", () => {
  const result = creditNoteFormSchema.safeParse({
    ...formInput,
    lineItems: [{ ...formInput.lineItems[0], taxRateId: "", discountKind: "none" }]
  })

  expect(result).toEqual({
    success: true,
    data: expect.objectContaining({
      lineItems: [expect.objectContaining({ taxRateId: null })]
    })
  })
})

test("transforms a decimal amount into integer cents and keeps the quantity as text", () => {
  const result = creditNoteFormSchema.parse(formInput)

  expect(result.lineItems[0]).toEqual(
    expect.objectContaining({ unitPrice: 10000, discountAmount: 500, quantity: "1.5" })
  )
})

test("rejects a credit note with no line items", () => {
  const result = creditNoteFormSchema.safeParse({ ...formInput, lineItems: [] })

  expect(result.success).toBe(false)
})

test("rejects a percentage discount with no percentage supplied", () => {
  const result = creditNoteFormSchema.safeParse({
    ...formInput,
    lineItems: [{ ...formInput.lineItems[0], discountKind: "percentage", discountPercentage: "" }]
  })

  expect(result.success).toBe(false)
})

test("gives quantities and percentages back as decimal text without trailing zeros", () => {
  const [lineItem] = formInput.lineItems

  const result = creditNoteFormSchema.safeParse({
    ...formInput,
    lineItems: [
      { ...lineItem, quantity: " 2.00 " },
      { ...lineItem, quantity: "0.29", discountKind: "percentage", discountPercentage: "10.50" }
    ]
  })

  expect(result.data?.lineItems.map(({ quantity }) => quantity)).toEqual(["2", "0.29"])
  expect(result.data?.lineItems.map(({ discountPercentage }) => discountPercentage)).toEqual([
    null,
    "10.5"
  ])
})

test.each(["", "0", "0.00", "-1", "1.", "1.234", "1,5", "1e3"])(
  "refuses the quantity %j",
  (quantity) => {
    const result = creditNoteFormSchema.safeParse({
      ...formInput,
      lineItems: [{ ...formInput.lineItems[0], quantity }]
    })

    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      "Quantity must be a positive number"
    ])
  }
)

test.each(["-5", "100.01", "7.", "9.975", "abc"])(
  "refuses the discount percentage %j",
  (discountPercentage) => {
    const result = creditNoteFormSchema.safeParse({
      ...formInput,
      lineItems: [{ ...formInput.lineItems[0], discountPercentage }]
    })

    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      "Enter a percentage between 0 and 100"
    ])
  }
)

test("rejects an invoice id that is not a uuid", () => {
  const result = createCreditNoteSchema.safeParse({ ...formInput, invoiceId: "not-a-uuid" })

  expect(result.success).toBe(false)
})
