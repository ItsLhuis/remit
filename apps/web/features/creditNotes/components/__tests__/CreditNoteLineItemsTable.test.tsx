import { cleanup, render, screen } from "@testing-library/react"

import { afterEach, expect, test, vi } from "vitest"

import { CreditNoteLineItemsTable } from "../CreditNoteLineItemsTable"

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

afterEach(cleanup)

test("shows a line in the number format of its locale, with every decimal of its price", () => {
  const lineItem = {
    id: "00000000-0000-4000-8000-000000000001",
    position: 0,
    description: "Partial refund",
    unit: "hour",
    quantity: "1.234567",
    unitPrice: "0.0042",
    discountPercentage: null,
    discountAmountCents: null,
    taxPercentage: "9.975000",
    subtotalCents: 1,
    taxAmountCents: 0,
    totalCents: 1
  }

  render(<CreditNoteLineItemsTable lineItems={[lineItem]} currency="EUR" locale="de-DE" />)

  expect(screen.getByRole("cell", { name: "1,234567" })).toBeInTheDocument()
  expect(screen.getByRole("cell", { name: "0,0042\u00a0€" })).toBeInTheDocument()
  expect(screen.getByRole("cell", { name: "9,975%" })).toBeInTheDocument()
})
