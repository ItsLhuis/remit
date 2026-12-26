import { cleanup, render, screen } from "@testing-library/react"

import { NuqsTestingAdapter } from "nuqs/adapters/testing"

import { afterEach, expect, test } from "vitest"

import { TooltipProvider } from "@/components/ui"

import { toStoredAmount } from "@/tests/support/storedAmount"

import { type InvoiceListItem } from "../../../types"
import { ClientInvoicesPanel } from "../ClientInvoicesPanel"

function makeInvoice(typed: string, currency: string): InvoiceListItem {
  return {
    id: `${typed}-${currency}`,
    projectId: null,
    number: `INV ${typed} ${currency}`,
    status: "sent",
    currency,
    totalCents: toStoredAmount(typed, currency),
    amountPaidCents: 0,
    creditedCents: 0,
    issueDate: null,
    dueDate: null,
    paidAt: null,
    createdAt: new Date("2026-08-01T10:00:00.000Z")
  }
}

afterEach(cleanup)

test.each(["total", "outstanding"])(
  "sorts invoices of several currencies by the number a person reads (%s)",
  (column) => {
    render(
      <NuqsTestingAdapter searchParams={{ invoice_sort: `[{"id":"${column}","desc":true}]` }}>
        <TooltipProvider>
          <ClientInvoicesPanel
            invoices={[
              makeInvoice("1.250", "KWD"),
              makeInvoice("400.00", "EUR"),
              makeInvoice("500", "JPY")
            ]}
            locale="en"
          />
        </TooltipProvider>
      </NuqsTestingAdapter>
    )

    expect(screen.getAllByText(/^INV /).map((number) => number.textContent)).toEqual([
      "INV 500 JPY",
      "INV 400.00 EUR",
      "INV 1.250 KWD"
    ])
  }
)
