import { expect, test } from "vitest"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { type ExpenseListItem } from "../../types"
import { toExpenseFormData } from "../toExpenseFormData"

const expense: ExpenseListItem = {
  id: "00000000-0000-4000-8000-000000000c31",
  spentAt: new Date("2026-08-06T00:00:00.000Z"),
  category: "Travel",
  description: "Train to client site",
  projectId: null,
  projectName: null,
  clientId: null,
  clientName: null,
  amountCents: 0,
  currency: "EUR",
  rebillable: false,
  markupPercentage: null,
  rebillableCents: 0,
  invoicedInId: null,
  receipt: null,
  deletedAt: null
}

test.each([
  { currency: "EUR", typed: "120.50" },
  { currency: "JPY", typed: "500" },
  { currency: "KWD", typed: "1.250" }
])("gives the form $typed as it was typed in $currency", ({ currency, typed }) => {
  const form = toExpenseFormData({
    ...expense,
    currency,
    amountCents: toStoredAmount(typed, currency)
  })

  expect(form).toMatchObject({ currency, amount: typed })
})

test("gives the form empty text for what an expense does not have", () => {
  const form = toExpenseFormData(expense)

  expect(form).toMatchObject({
    projectId: "",
    clientId: "",
    spentAt: "2026-08-06",
    markupPercentage: "",
    receipt: null
  })
})
