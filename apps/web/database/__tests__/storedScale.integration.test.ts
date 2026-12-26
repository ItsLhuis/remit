import { beforeEach, expect, test, vi } from "vitest"

import { expenses, invoices, lineItems, payments, projects } from "@/database/schema"

import { createExpense } from "@/features/expenses/server"

import { createInvoice, sendInvoice } from "@/features/invoices/server"

import { recordPayment } from "@/features/payments/server"

import { createProject } from "@/features/projects/server"

import { makeClient, makeProject, makeSettings, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn()
}))

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

vi.mock("next/headers", () => ({ headers: mocks.headers }))

vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }))

vi.mock("@/lib/auth/session", () => ({
  getCurrentRole: mocks.getCurrentRole,
  getSession: mocks.getSession
}))

vi.mock("@/lib/events", () => ({ emit: vi.fn() }))

vi.mock("@/lib/jobs", () => ({ enqueueJob: vi.fn(), registerJobHandler: vi.fn() }))

const ownerId = "00000000-0000-4000-8000-000000000a51"
const ownerEmail = "owner-stored-scale@example.com"

beforeEach(async () => {
  vi.clearAllMocks()

  await makeUser({ id: ownerId, email: ownerEmail })
  await makeSettings()

  mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
  mocks.getSession.mockResolvedValue({
    session: { id: "session-stored-scale-owner" },
    user: { id: ownerId, email: ownerEmail }
  })
  mocks.getCurrentRole.mockResolvedValue("owner")
})

// The proof, from the action to the row, of which integer each amount is stored as. Typing an amount
// and reading it back proves less, because it also passes when both ends share a wrong scale.
const typedAmounts = [
  { typed: "12.34", currency: "EUR", stored: 1234 },
  { typed: "500", currency: "JPY", stored: 500 },
  { typed: "1.250", currency: "KWD", stored: 1250 }
]

test.each(typedAmounts)(
  "stores $typed $currency as $stored on an invoice and on its payment",
  async ({ typed, currency, stored }) => {
    const project = await makeProject({ currency })
    const created = await createInvoice({
      projectId: project.id,
      currency,
      templateId: "",
      issueDate: "",
      dueDate: "",
      notes: "",
      discountKind: "none",
      discountPercentage: "",
      discountAmount: "",
      lineItems: [
        {
          description: "Workshop",
          unit: "",
          quantity: "1",
          unitPrice: typed,
          discountKind: "none",
          discountPercentage: "",
          discountAmount: "",
          taxRateId: ""
        }
      ]
    })

    if ("error" in created) throw new Error(created.error)

    const invoiceId = created.data.invoice.id

    await sendInvoice({ id: invoiceId })

    const paid = await recordPayment({
      invoiceId,
      amount: typed,
      paidAt: "2026-07-01",
      method: "bank_transfer",
      reference: "",
      notes: ""
    })

    const amounts = { subtotalCents: stored, taxAmountCents: 0, totalCents: stored }

    expect("data" in paid).toBe(true)
    expect(await database.select().from(lineItems)).toMatchObject([amounts])
    expect(await database.select().from(payments)).toMatchObject([
      { amountCents: stored, currency }
    ])
    expect(await database.select().from(invoices)).toMatchObject([
      { ...amounts, currency, amountPaidCents: stored, status: "paid" }
    ])
  }
)

test.each(typedAmounts)(
  "stores $typed $currency as $stored on an expense",
  async ({ typed, currency, stored }) => {
    const created = await createExpense({
      projectId: "",
      clientId: "",
      spentAt: "2026-08-06",
      amount: typed,
      currency,
      category: "Travel",
      description: "Train to client site",
      rebillable: false,
      markupPercentage: "",
      receipt: null
    })

    expect("data" in created).toBe(true)
    expect(await database.select().from(expenses)).toMatchObject([
      { amountCents: stored, currency }
    ])
  }
)

test.each(typedAmounts)(
  "stores $typed $currency as $stored on the budget of a project",
  async ({ typed, currency, stored }) => {
    const client = await makeClient({ currency })
    const created = await createProject({
      clientId: client.id,
      name: "Website",
      budget: typed,
      hourlyRate: "",
      startDate: "",
      endDate: "",
      description: "",
      status: "active"
    })

    expect("data" in created).toBe(true)
    expect(await database.select().from(projects)).toMatchObject([
      { budgetCents: stored, currency }
    ])
  }
)
