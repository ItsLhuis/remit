import { expect, test } from "vitest"

import { paymentFormSchema, type PaymentFormInputValues } from "../schemas"

const formInput: PaymentFormInputValues = {
  amount: "100.00",
  paidAt: "2026-07-01",
  method: "bank_transfer",
  reference: "",
  notes: ""
}

// The currency is the invoice's, which only the action knows.
test.each(["100.00", "12.345", "90071992547409.92"])(
  "keeps the amount %j as it was typed",
  (amount) => {
    expect(paymentFormSchema.parse({ ...formInput, amount: ` ${amount} ` }).amount).toBe(amount)
  }
)

test.each([
  { amount: "", message: "Amount is required" },
  { amount: "1,5", message: "Enter a valid amount" },
  { amount: "-5", message: "Enter a valid amount" },
  { amount: "0", message: "Amount must be greater than zero" },
  { amount: "0.00", message: "Amount must be greater than zero" }
])("refuses the amount $amount", ({ amount, message }) => {
  const result = paymentFormSchema.safeParse({ ...formInput, amount })

  expect(result.error?.issues[0]?.message).toBe(message)
})
