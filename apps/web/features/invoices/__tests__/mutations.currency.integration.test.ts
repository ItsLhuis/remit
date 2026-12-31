import { eq } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, invoices } from "@/database/schema"

import {
  makeInvoice,
  makeLineItem,
  makeProject,
  makeProposal,
  makeSettings,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn()
}))

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn()
}))

vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: mocks.getSession
    }
  }
}))

vi.mock("@/lib/auth/session", () => ({
  getCurrentRole: mocks.getCurrentRole
}))

vi.mock("@/lib/events", () => ({
  emit: vi.fn()
}))

vi.mock("@/lib/jobs", () => ({
  enqueueJob: vi.fn()
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000c11"
const ownerEmail = "owner-invoice-currency@example.com"

function makeInvoiceInput(overrides?: Record<string, unknown>) {
  return {
    currency: "EUR",
    templateId: "",
    issueDate: "",
    dueDate: "",
    notes: "",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    lineItems: [
      {
        description: "Implementation sprint",
        unit: "day",
        quantity: "2",
        unitPrice: "500.00",
        discountKind: "none",
        discountPercentage: "",
        discountAmount: "",
        taxRateId: ""
      }
    ],
    ...overrides
  }
}

// `chk_proposals_response` refuses an accepted proposal without a recorded response.
async function makeAcceptedProposal(overrides: { projectId: string; currency: string }) {
  return makeProposal({
    status: "accepted",
    issuedAt: new Date("2026-07-01T00:00:00.000Z"),
    respondedAt: new Date("2026-07-05T00:00:00.000Z"),
    respondedIp: "203.0.113.10",
    ...overrides
  })
}

async function readAuditMetadata(event: "invoice.created" | "invoice.updated") {
  const [entry] = await database.select().from(auditLogs).where(eq(auditLogs.event, event))

  return entry?.metadata
}

describe("the currency of an invoice", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings()

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: "session-invoice-currency-owner" },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  test.each([
    ["BGN", "BGN is not available, select another currency"],
    ["XAU", "Select a currency"],
    ["ZZZ", "Select a currency"]
  ])("refuses a new invoice in %s", async (currency, message) => {
    const { createInvoice } = await import("../mutations")

    const project = await makeProject()

    const result = await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({ currency })
    })

    expect(result).toEqual({ error: message })
    expect(await database.select().from(invoices)).toEqual([])
  })

  test("saves a draft whose currency was withdrawn without changing its currency", async () => {
    const { updateInvoice } = await import("../mutations")

    const invoice = await makeInvoice({ currency: "BGN" })

    const result = await updateInvoice({
      id: invoice.id,
      ...makeInvoiceInput({ currency: "BGN", notes: "Net 30" })
    })
    const [stored] = await database.select().from(invoices)

    expect("data" in result).toBe(true)
    expect(stored).toMatchObject({ currency: "BGN", notes: "Net 30" })
  })

  test.each([
    ["EUR", "BGN"],
    ["BGN", "EEK"]
  ])("refuses to move a draft from %s to %s", async (held, currency) => {
    const { updateInvoice } = await import("../mutations")

    const invoice = await makeInvoice({ currency: held })

    const result = await updateInvoice({ id: invoice.id, ...makeInvoiceInput({ currency }) })
    const [stored] = await database.select().from(invoices)

    expect(result).toEqual({ error: `${currency} is not available, select another currency` })
    expect(stored?.currency).toBe(held)
  })

  test("keeps the proposal's currency when it has been withdrawn", async () => {
    const { createInvoiceFromProposal } = await import("../conversion")

    const project = await makeProject()
    const proposal = await makeAcceptedProposal({ projectId: project.id, currency: "BGN" })

    await makeLineItem({ proposalId: proposal.id, position: 0 })

    const result = await createInvoiceFromProposal({ proposalId: proposal.id })
    const [stored] = await database.select().from(invoices)

    expect("data" in result).toBe(true)
    expect(stored?.currency).toBe("BGN")
  })

  test("names the currency of the total in the audit entry of a create", async () => {
    const { createInvoice } = await import("../mutations")

    const project = await makeProject()

    const result = await createInvoice({
      projectId: project.id,
      ...makeInvoiceInput({ currency: "JPY" })
    })

    expect("data" in result).toBe(true)
    expect(await readAuditMetadata("invoice.created")).toMatchObject({
      totalCents: toStoredAmount("1000", "JPY"),
      currency: "JPY"
    })
  })

  test("names the new currency in the audit entry of an update that changes it", async () => {
    const { updateInvoice } = await import("../mutations")

    const invoice = await makeInvoice({ currency: "EUR" })

    const result = await updateInvoice({
      id: invoice.id,
      ...makeInvoiceInput({ currency: "JPY" })
    })

    expect("data" in result).toBe(true)
    expect(await readAuditMetadata("invoice.updated")).toMatchObject({
      totalCents: toStoredAmount("1000", "JPY"),
      currency: "JPY"
    })
  })

  test("names the proposal's currency in the audit entry of a conversion", async () => {
    const { createInvoiceFromProposal } = await import("../conversion")

    const project = await makeProject()
    const proposal = await makeAcceptedProposal({ projectId: project.id, currency: "JPY" })

    await makeLineItem({ proposalId: proposal.id, position: 0, quantity: "2", unitPrice: "500" })

    const result = await createInvoiceFromProposal({ proposalId: proposal.id })

    expect("data" in result).toBe(true)
    expect(await readAuditMetadata("invoice.created")).toMatchObject({
      proposalId: proposal.id,
      totalCents: toStoredAmount("1000", "JPY"),
      currency: "JPY"
    })
  })
})
