import { useForm } from "react-hook-form"

import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, describe, expect, test, vi } from "vitest"

import { TooltipProvider } from "@/components/ui"

import { type CreditNoteFormInputValues } from "../../../schemas"
import { type CreditNoteTaxRateOption } from "../../../types"
import { CreditNotePricingSection } from "../CreditNotePricingSection"

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: {},
    ready: true,
    locales: {}
  })
}))

const TAX_RATE_ID = "00000000-0000-4000-8000-000000000e21"

const taxRates: CreditNoteTaxRateOption[] = [
  { id: TAX_RATE_ID, name: "VAT 23", percentage: "23.00", isDefault: false }
]

type LineItemValues = CreditNoteFormInputValues["lineItems"][number]

function makeLineItem(overrides?: Partial<LineItemValues>): LineItemValues {
  return {
    description: "Discovery",
    unit: "",
    quantity: "1",
    unitPrice: "100.00",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    taxRateId: "",
    ...overrides
  }
}

type PricingHarnessProps = {
  values: Partial<CreditNoteFormInputValues>
  currency?: string
}

const PricingHarness = ({ values, currency = "EUR" }: PricingHarnessProps) => {
  const form = useForm<CreditNoteFormInputValues>({
    defaultValues: {
      reason: "",
      lineItems: [makeLineItem()],
      ...values
    }
  })

  return (
    <CreditNotePricingSection
      control={form.control}
      taxRates={taxRates}
      currency={currency}
      locale="en"
      outstandingCents={100_000}
      disabled={false}
      onDiscountTermsChange={() => {}}
    />
  )
}

// IconButton renders a Radix Tooltip, which throws outside a provider the app supplies globally.
function renderPricing(values: Partial<CreditNoteFormInputValues>, currency?: string) {
  return render(
    <TooltipProvider>
      <PricingHarness values={values} currency={currency} />
    </TooltipProvider>
  )
}

function expectTotal(expected: string): void {
  expect(screen.getByText("creditNotes.totals.total").nextSibling).toHaveTextContent(expected)
}

afterEach(cleanup)

describe("the live totals of the credit note form", () => {
  test("prices the lines with the arithmetic the server uses", () => {
    renderPricing({ lineItems: [makeLineItem({ quantity: "0.29", unitPrice: "0.50" })] })

    expectTotal("€0.15")
  })

  // 0.0042 × 12,345 is 51.849.
  test("prices a unit price below a cent", () => {
    renderPricing({ lineItems: [makeLineItem({ quantity: "12345", unitPrice: "0.0042" })] })

    expectTotal("€51.85")
  })

  // 100.00 less half is 50.00 and 23 % of that is 11.50, and 20.00 less 5.00 is 15.00.
  test("applies the tax rate and both kinds of discount", () => {
    renderPricing({
      lineItems: [
        makeLineItem({
          discountKind: "percentage",
          discountPercentage: "50",
          taxRateId: TAX_RATE_ID
        }),
        makeLineItem({ unitPrice: "20.00", discountKind: "fixed", discountAmount: "5.00" })
      ]
    })

    expectTotal("€76.50")
  })

  test.each([
    { typed: "1.", expected: "€100.00" },
    { typed: "1.5", expected: "€150.00" },
    { typed: "", expected: "€0.00" },
    { typed: "-2", expected: "€0.00" },
    { typed: "1,5", expected: "€0.00" },
    { typed: "1e3", expected: "€0.00" },
    { typed: "1.2345678", expected: "€0.00" }
  ])("shows $expected for a quantity of $typed", ({ typed, expected }) => {
    renderPricing({ lineItems: [makeLineItem({ quantity: typed })] })

    expectTotal(expected)
  })

  test.each([
    { typed: "", expected: "€0.00" },
    { typed: "-5", expected: "€0.00" },
    { typed: "0.00000000001", expected: "€0.00" },
    { typed: "12.", expected: "€12.00" },
    { typed: "12.345", expected: "€12.35" },
    { typed: " 12.3 ", expected: "€12.30" }
  ])("shows $expected for a unit price of $typed", ({ typed, expected }) => {
    renderPricing({ lineItems: [makeLineItem({ unitPrice: typed })] })

    expectTotal(expected)
  })

  test.each([
    { kind: "percentage", typed: "-5", expected: "€100.00" },
    { kind: "percentage", typed: "7.", expected: "€93.00" },
    { kind: "percentage", typed: "100.01", expected: "€0.00" },
    { kind: "percentage", typed: "abc", expected: "€100.00" },
    { kind: "fixed", typed: "-5", expected: "€100.00" },
    { kind: "fixed", typed: "12.345", expected: "€100.00" },
    { kind: "fixed", typed: "250", expected: "€0.00" },
    { kind: "fixed", typed: "99999999999999999999", expected: "€0.00" }
  ] as const)("shows $expected for a $kind discount of $typed", ({ kind, typed, expected }) => {
    renderPricing({
      lineItems: [
        makeLineItem({ discountKind: kind, discountPercentage: typed, discountAmount: typed })
      ]
    })

    expectTotal(expected)
  })

  // 10 less 1.250 is 8.750.
  test("reads a fixed discount in the currency of the invoice", () => {
    renderPricing(
      {
        lineItems: [
          makeLineItem({ unitPrice: "10", discountKind: "fixed", discountAmount: "1.250" })
        ]
      },
      "KWD"
    )

    expectTotal("KWD 8.750")
  })

  test.each([
    { part: "a line", lineItems: [makeLineItem({ quantity: "999999999999999" })] },
    { part: "a price", lineItems: [makeLineItem({ unitPrice: "99999999999999999999" })] },
    {
      part: "the sum of two lines",
      lineItems: [
        makeLineItem({ unitPrice: "90071992547409.91" }),
        makeLineItem({ unitPrice: "0.01" })
      ]
    }
  ])("shows zero when $part is too large to hold", ({ lineItems }) => {
    renderPricing({ lineItems })

    expectTotal("€0.00")
  })

  test("keeps pricing while a quantity too large to hold is typed and then corrected", async () => {
    const user = userEvent.setup()

    renderPricing({})

    const quantity = screen.getByLabelText("creditNotes.lineItems.quantityColumn")

    await user.click(quantity)
    await user.paste("99999999999999")
    expectTotal("€0.00")

    await user.clear(quantity)
    await user.paste("2")
    expectTotal("€200.00")
  })
})
