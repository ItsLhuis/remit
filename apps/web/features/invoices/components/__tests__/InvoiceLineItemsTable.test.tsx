import { cleanup, render, screen } from "@testing-library/react"

import { afterEach, expect, test, vi } from "vitest"

import { InvoiceLineItemsTable } from "../InvoiceLineItemsTable"

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

afterEach(cleanup)

test("shows a quantity and a tax percentage in the number format of its locale", () => {
  const lineItem = {
    id: "00000000-0000-4000-8000-000000000001",
    position: 0,
    description: "Implementation sprint",
    unit: "hour",
    quantity: "1.234567",
    unitPriceCents: 10_000,
    discountPercentage: null,
    discountAmountCents: null,
    taxPercentage: "9.975000",
    subtotalCents: 12_346,
    taxAmountCents: 1_232,
    totalCents: 13_578
  }

  render(<InvoiceLineItemsTable lineItems={[lineItem]} currency="EUR" locale="de-DE" />)

  expect(screen.getByRole("cell", { name: "1,234567" })).toBeInTheDocument()
  expect(screen.getByRole("cell", { name: "9,975%" })).toBeInTheDocument()
})
