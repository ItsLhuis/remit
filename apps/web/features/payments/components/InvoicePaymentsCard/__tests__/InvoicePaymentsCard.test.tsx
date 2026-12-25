import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, expect, test, vi } from "vitest"

import { TooltipProvider } from "@/components/ui"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { InvoicePaymentsCard } from "../InvoicePaymentsCard"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() })
}))

vi.mock("../../../mutations", () => ({
  recordPayment: vi.fn(),
  softDeletePayment: vi.fn(),
  updatePayment: vi.fn()
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } })
}))

const invoiceId = "00000000-0000-4000-8000-000000000b01"

function renderCard({ currency, amount }: { currency: string; amount: string }): void {
  const amountCents = toStoredAmount(amount, currency)

  render(
    <TooltipProvider>
      <InvoicePaymentsCard
        invoiceId={invoiceId}
        currency={currency}
        locale="en"
        amountPaidCents={amountCents}
        outstandingCents={amountCents}
        payments={[
          {
            id: "00000000-0000-4000-8000-000000000b02",
            invoiceId,
            method: "bank_transfer",
            amountCents,
            currency,
            paidAt: new Date("2026-03-09T00:00:00.000Z"),
            reference: "",
            notes: ""
          }
        ]}
        canRecord
      />
    </TooltipProvider>
  )
}

afterEach(cleanup)

const amounts = [
  { currency: "EUR", amount: "12.50" },
  { currency: "JPY", amount: "500" },
  { currency: "KWD", amount: "1.250" }
]

test.each(amounts)(
  "offers the $amount $currency still owed as the amount of a new payment",
  async ({ currency, amount }) => {
    renderCard({ currency, amount })

    await userEvent.click(screen.getByRole("button", { name: "payments.actions.record" }))

    expect(screen.getByLabelText("payments.fields.amount")).toHaveValue(amount)
  }
)

test.each(amounts)(
  "shows a payment of $amount $currency as $amount in its form",
  async ({ currency, amount }) => {
    renderCard({ currency, amount })

    await userEvent.click(screen.getByRole("button", { name: "payments.list.rowActions" }))
    await userEvent.click(screen.getByRole("menuitem", { name: "payments.actions.edit" }))

    expect(screen.getByLabelText("payments.fields.amount")).toHaveValue(amount)
  }
)
