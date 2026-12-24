import { describe, expect, test } from "vitest"

// The pure services entry rather than the feature barrel: that barrel reaches components and through
// them `lib/auth`, which validates the environment at import time and exits a unit-test process.
import { MERGE_VARIABLES } from "@/features/templates/services"

import {
  buildProposalRenderData,
  type ProposalRenderDataInput,
  type ProposalRenderLineItem
} from "../proposalRenderData"

function makeInput(overrides: Partial<ProposalRenderDataInput> = {}): ProposalRenderDataInput {
  return {
    proposal: {
      number: "PRO-0001",
      currency: "EUR",
      subtotalCents: 100_000,
      discountAmountTotalCents: 10_000,
      taxAmountCents: 20_700,
      totalCents: 110_700,
      validUntil: new Date(Date.UTC(2026, 8, 1)),
      issuedAt: new Date(Date.UTC(2026, 7, 1)),
      notes: null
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
    lineItems: [],
    statusLabel: "Sent",
    locale: "en",
    ...overrides
  }
}

function makeLineItem(overrides: Partial<ProposalRenderLineItem> = {}): ProposalRenderLineItem {
  return {
    description: "Discovery workshop",
    unit: "day",
    quantity: "2.000000",
    unitPrice: "500.0000000000",
    discountType: null,
    discountPercentage: null,
    discountAmountCents: null,
    taxPercentageSnapshot: "23.000000",
    subtotalCents: 100_000,
    taxAmountCents: 23_000,
    totalCents: 123_000,
    ...overrides
  }
}

describe("buildProposalRenderData", () => {
  // A token whose key is absent renders as its raw `{{...}}` source in the finished document, so a
  // variable added to the whitelist without a key here is a visible defect on a document a client
  // receives. This is the assertion that keeps the two lists in step.
  test("provides a value for every merge variable the proposal type whitelists", () => {
    const values = buildProposalRenderData(makeInput()).values

    const missing = MERGE_VARIABLES.proposal.filter((variable) => !(variable in values))

    expect(missing).toEqual([])
  })

  // A proposal takes no payment, so its whitelist omits the group entirely. Emitting bank details on
  // a document that never asks for money would be a real leak, not a cosmetic one.
  test("emits no payment details", () => {
    const values = buildProposalRenderData(makeInput()).values

    expect(Object.keys(values).some((key) => key.startsWith("payment."))).toBe(false)
  })

  test("formats the validity date and the discount from integer minor units", () => {
    const values = buildProposalRenderData(makeInput()).values

    expect(values["proposal.discount"]).toBe("€100.00")
    expect(values["proposal.validUntil"]).not.toBe("")
  })

  test("prints every decimal of a unit price, and at least those of the currency", () => {
    const data = buildProposalRenderData(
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
    const data = buildProposalRenderData(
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

  test("renders a percentage line discount as a percentage", () => {
    const data = buildProposalRenderData(
      makeInput({
        lineItems: [makeLineItem({ discountType: "percentage", discountPercentage: "15.000000" })]
      })
    )

    expect(data.lineItems?.[0]?.["lineItem.discount"]).toBe("15%")
  })

  test("renders a fixed line discount as money", () => {
    const data = buildProposalRenderData(
      makeInput({
        lineItems: [makeLineItem({ discountType: "fixed", discountAmountCents: 7_500 })]
      })
    )

    expect(data.lineItems?.[0]?.["lineItem.discount"]).toBe("€75.00")
  })

  test("leaves the discount blank on a line that has none or whose value is missing", () => {
    const data = buildProposalRenderData(
      makeInput({
        lineItems: [
          makeLineItem(),
          makeLineItem({ discountType: "percentage", discountPercentage: null }),
          makeLineItem({ discountType: "fixed", discountAmountCents: null })
        ]
      })
    )

    expect(data.lineItems?.map((item) => item["lineItem.discount"])).toEqual(["", "", ""])
  })
})
