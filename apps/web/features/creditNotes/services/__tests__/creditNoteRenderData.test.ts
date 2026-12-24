import { describe, expect, test } from "vitest"

// The pure services entry rather than the feature barrel: that barrel reaches components and through
// them `lib/auth`, which validates the environment at import time and exits a unit-test process.
import { MERGE_VARIABLES } from "@/features/templates/services"

import {
  buildCreditNoteRenderData,
  type CreditNoteRenderDataInput,
  type CreditNoteRenderLineItem
} from "../creditNoteRenderData"

function makeInput(overrides: Partial<CreditNoteRenderDataInput> = {}): CreditNoteRenderDataInput {
  return {
    creditNote: {
      number: "CN-0001",
      reason: "Overcharged",
      currency: "EUR",
      subtotalCents: 50_000,
      taxAmountCents: 11_500,
      totalCents: 61_500,
      issuedAt: new Date(Date.UTC(2026, 7, 1)),
      invoiceNumber: "INV-0007"
    },
    client: null,
    business: {
      name: "Remit",
      email: null,
      phone: null,
      website: null,
      taxId: null,
      addressLine1: null,
      addressLine2: null,
      city: null,
      state: null,
      postalCode: null,
      country: null
    },
    payment: {
      iban: "IE29AIBK93115212345678",
      bankName: "Bank",
      instructions: null,
      termsDays: 30
    },
    lineItems: [],
    locale: "en",
    ...overrides
  }
}

function makeLineItem(overrides: Partial<CreditNoteRenderLineItem> = {}): CreditNoteRenderLineItem {
  return {
    description: "Cancelled sprint",
    unit: "day",
    quantity: "2.000000",
    unitPrice: "250.0000000000",
    discountType: null,
    discountPercentage: null,
    discountAmountCents: null,
    taxPercentageSnapshot: "23.000000",
    subtotalCents: 50_000,
    taxAmountCents: 11_500,
    totalCents: 61_500,
    ...overrides
  }
}

describe("buildCreditNoteRenderData", () => {
  test("provides a value for every merge variable the credit note type whitelists", () => {
    const values = buildCreditNoteRenderData(makeInput()).values

    const missing = MERGE_VARIABLES.credit_note.filter((variable) => !(variable in values))

    expect(missing).toEqual([])
  })

  // The refund has to say where the money goes back to, which is why this type whitelists the
  // payment group where a proposal does not.
  test("names the invoice it credits", () => {
    expect(buildCreditNoteRenderData(makeInput()).values["creditNote.invoiceNumber"]).toBe(
      "INV-0007"
    )
  })

  test("carries the payment details a refund is returned to", () => {
    const values = buildCreditNoteRenderData(makeInput()).values

    expect(values["payment.iban"]).toBe("IE29AIBK93115212345678")
  })

  test("formats totals from integer minor units", () => {
    const values = buildCreditNoteRenderData(makeInput()).values

    expect(values["creditNote.total"]).toBe("€615.00")
  })

  test("prints every decimal of a unit price, and at least those of the currency", () => {
    const data = buildCreditNoteRenderData(
      makeInput({
        lineItems: [
          makeLineItem({ unitPrice: "95.0000000000" }),
          makeLineItem({ unitPrice: "0.0042000000" })
        ]
      })
    )

    expect(data.lineItems?.map((item) => item["lineItem.unitPrice"])).toEqual(["€95.00", "€0.0042"])
  })

  test("prints the quantity and the percentages of a line without trailing zeros", () => {
    const data = buildCreditNoteRenderData(
      makeInput({
        lineItems: [
          makeLineItem(),
          makeLineItem({ quantity: "1.234567", taxPercentageSnapshot: "9.975000" })
        ]
      })
    )

    expect(
      data.lineItems?.map((item) => [item["lineItem.quantity"], item["lineItem.taxPercentage"]])
    ).toEqual([
      ["2", "23%"],
      ["1.234567", "9.975%"]
    ])
  })

  test("prints the discount of a line as it was typed, and nothing on a line that has none", () => {
    const data = buildCreditNoteRenderData(
      makeInput({
        lineItems: [
          makeLineItem({ discountType: "percentage", discountPercentage: "12.500000" }),
          makeLineItem({ discountType: "fixed", discountAmountCents: 7_500 }),
          makeLineItem()
        ]
      })
    )

    expect(data.lineItems?.map((item) => item["lineItem.discount"])).toEqual([
      "12.5%",
      "€75.00",
      ""
    ])
  })
})
