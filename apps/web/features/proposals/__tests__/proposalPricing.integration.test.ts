import { and, asc, eq, isNull } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { lineItems, proposals, settings } from "@/database/schema"

import {
  makeLineItem,
  makeProject,
  makeProposal,
  makeSettings,
  makeTaxRate,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn()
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
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000b12"
const ownerEmail = "owner-proposal-pricing@example.com"

const TOO_LARGE = "The amounts on this proposal are too large. Lower a quantity or a price"

function makeLineItemInput(overrides?: Record<string, unknown>) {
  return {
    description: "Discovery workshop",
    unit: "day",
    quantity: "1",
    unitPrice: "100.00",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    taxRateId: "",
    ...overrides
  }
}

function makeProposalInput(overrides?: Record<string, unknown>) {
  return {
    projectId: "",
    clientId: "",
    currency: "EUR",
    templateId: "",
    validUntil: "",
    notes: "",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    lineItems: [makeLineItemInput()],
    ...overrides
  }
}

// A fixed discount that cannot be stored would otherwise read as no discount, and the client would
// be quoted the full price.
const refusedDiscounts = [
  { typed: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
  { typed: "90071992547409.92", message: "This amount is too large" },
  { typed: "99999999999999999999", message: "This amount is too large" }
].flatMap(({ typed, message }) => {
  const discount = { discountKind: "fixed", discountAmount: typed }

  return [
    { part: "the document", typed, message, overrides: discount },
    { part: "a line", typed, message, overrides: { lineItems: [makeLineItemInput(discount)] } }
  ]
})

async function readProposal() {
  const [proposal] = await database.select().from(proposals)

  if (!proposal) throw new Error("readProposal: no proposal stored")

  const lines = await database
    .select()
    .from(lineItems)
    .where(and(eq(lineItems.proposalId, proposal.id), isNull(lineItems.deletedAt)))
    .orderBy(asc(lineItems.position))

  return { proposal, lines }
}

describe("the amounts of a proposal", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings({ nextProposalNumber: 1 })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: "session-proposal-pricing-owner" },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  // 0.29 × 0.50 is 0.145, one cent less as floats.
  test("stores the cent that floats lose", async () => {
    const { createProposal } = await import("../mutations")

    const project = await makeProject()

    await createProposal(
      makeProposalInput({
        projectId: project.id,
        lineItems: [makeLineItemInput({ quantity: "0.29", unitPrice: "0.50" })]
      })
    )

    const { proposal, lines } = await readProposal()

    expect(proposal.totalCents).toBe(15)
    expect(lines).toEqual([
      expect.objectContaining({
        quantity: "0.290000",
        unitPrice: "0.5000000000",
        totalCents: 15
      })
    ])
  })

  test("gives the edit form the numbers that were typed, without trailing zeros", async () => {
    const { createProposal } = await import("../mutations")

    const project = await makeProject()

    const result = await createProposal(
      makeProposalInput({
        projectId: project.id,
        discountKind: "percentage",
        discountPercentage: "10.00",
        lineItems: [
          makeLineItemInput({
            quantity: "1.50",
            discountKind: "percentage",
            discountPercentage: "7.5"
          })
        ]
      })
    )

    expect(result).toEqual({
      data: {
        proposal: expect.objectContaining({
          discountPercentage: "10",
          lineItems: [
            expect.objectContaining({
              quantity: "1.5",
              unitPrice: "100.00",
              discountPercentage: "7.5"
            })
          ]
        })
      }
    })
  })

  // 1.234567 × 100.00 is 123.46, and 9.975 % of that is 12.32.
  test("carries six decimals from the form to the document and back", async () => {
    const { createProposal, updateProposal } = await import("../mutations")
    const { getProposalForEdit } = await import("../queries")
    const { buildProposalDocumentData } = await import("../documentData")

    const project = await makeProject()
    const taxRate = await makeTaxRate({ percentage: "9.975" })

    await createProposal(
      makeProposalInput({
        projectId: project.id,
        lineItems: [makeLineItemInput({ quantity: "1.234567", taxRateId: taxRate.id })]
      })
    )

    const { proposal } = await readProposal()
    const form = await getProposalForEdit({ id: proposal.id })
    const document = await buildProposalDocumentData(proposal.id)

    expect(form?.lineItems).toEqual([expect.objectContaining({ quantity: "1.234567" })])
    expect(document?.renderData.lineItems).toEqual([
      expect.objectContaining({
        "lineItem.quantity": "1.234567",
        "lineItem.taxPercentage": "9.975%",
        "lineItem.total": "€135.78"
      })
    ])

    const saved = await updateProposal(form)

    expect(saved).toEqual({ data: { proposal: form } })
  })

  // 0.0042 × 12,345 is 51.849.
  test("carries a price below a cent from the form to the document and back", async () => {
    const { createProposal, updateProposal } = await import("../mutations")
    const { getProposalDetail, getProposalForEdit } = await import("../queries")
    const { buildProposalDocumentData } = await import("../documentData")

    const project = await makeProject()

    await createProposal(
      makeProposalInput({
        projectId: project.id,
        lineItems: [makeLineItemInput({ quantity: "12345", unitPrice: "0.0042" })]
      })
    )

    const { proposal } = await readProposal()
    const form = await getProposalForEdit({ id: proposal.id })
    const detail = await getProposalDetail({ id: proposal.id })
    const document = await buildProposalDocumentData(proposal.id)

    expect(proposal.totalCents).toBe(5185)
    expect(form?.lineItems).toEqual([expect.objectContaining({ unitPrice: "0.0042" })])
    expect(detail?.lineItems).toEqual([expect.objectContaining({ unitPrice: "0.0042" })])
    expect(document?.renderData.lineItems).toEqual([
      expect.objectContaining({ "lineItem.unitPrice": "€0.0042", "lineItem.total": "€51.85" })
    ])

    const saved = await updateProposal(form)
    const { lines } = await readProposal()

    expect(saved).toEqual({ data: { proposal: form } })
    expect(lines).toEqual([
      expect.objectContaining({ unitPrice: "0.0042000000", totalCents: 5185 })
    ])
  })

  test("shows the quantities and percentages of a proposal without trailing zeros", async () => {
    const { getProposalDetail } = await import("../queries")

    const proposal = await makeProposal({ discountType: "percentage", discountPercentage: "12.50" })

    await makeLineItem({
      proposalId: proposal.id,
      quantity: "2.00",
      discountType: "percentage",
      discountPercentage: "10.00",
      taxPercentageSnapshot: "23.00"
    })

    const detail = await getProposalDetail({ id: proposal.id })

    expect(detail?.discountPercentage).toBe("12.5")
    expect(detail?.lineItems).toEqual([
      expect.objectContaining({ quantity: "2", discountPercentage: "10", taxPercentage: "23" })
    ])
  })

  // Line by line, 100.00 less 10 % is 90.00, 100.00 less 5.00 is 95.00 and 50.00 stays. The 47.00
  // off the document leaves 72.00, 76.00 and 40.00, and 23 % of the first is 16.56.
  test("keeps every amount when a draft is saved again unchanged", async () => {
    const { createProposal, updateProposal } = await import("../mutations")

    const project = await makeProject()
    const taxRate = await makeTaxRate({ percentage: "23" })

    const created = await createProposal(
      makeProposalInput({
        projectId: project.id,
        discountKind: "percentage",
        discountPercentage: "20",
        lineItems: [
          makeLineItemInput({
            discountKind: "percentage",
            discountPercentage: "10",
            taxRateId: taxRate.id
          }),
          makeLineItemInput({ discountKind: "fixed", discountAmount: "5.00" }),
          makeLineItemInput({ unitPrice: "50.00" })
        ]
      })
    )

    if ("error" in created) throw new Error(created.error)

    const result = await updateProposal(created.data.proposal)
    const { proposal, lines } = await readProposal()

    expect("data" in result).toBe(true)
    expect(lines.map((line) => line.totalCents)).toEqual([8856, 7600, 4000])
    expect(proposal).toMatchObject({
      subtotalCents: 25_000,
      discountAmountTotalCents: 6200,
      taxAmountCents: 1656,
      totalCents: 20_456
    })
  })

  test.each([
    { currency: "JPY", unitPrice: "500", total: "1500" },
    { currency: "KWD", unitPrice: "1.25", total: "3.750" }
  ])("prices three units at $unitPrice $currency", async ({ currency, unitPrice, total }) => {
    const { createProposal } = await import("../mutations")

    const project = await makeProject()

    await createProposal(
      makeProposalInput({
        projectId: project.id,
        currency,
        lineItems: [makeLineItemInput({ quantity: "3", unitPrice })]
      })
    )

    const { proposal } = await readProposal()

    expect(proposal.totalCents).toBe(toStoredAmount(total, currency))
  })

  test.each([
    { part: "a line", lineItem: { quantity: "99999999.99", unitPrice: "90071992547409.91" } },
    { part: "a unit price", lineItem: { unitPrice: "999999999999999999" } }
  ])("refuses a new proposal when $part is too large to hold", async ({ lineItem }) => {
    const { createProposal } = await import("../mutations")

    const project = await makeProject()

    const result = await createProposal(
      makeProposalInput({ projectId: project.id, lineItems: [makeLineItemInput(lineItem)] })
    )
    const [settingsRow] = await database.select().from(settings)

    expect(result).toEqual({ error: TOO_LARGE })
    expect(await database.select().from(proposals)).toEqual([])
    expect(settingsRow?.nextProposalNumber).toBe(1)
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("refuses an edit whose sum is too large to hold and keeps the draft", async () => {
    const { updateProposal } = await import("../mutations")

    const proposal = await makeProposal({ status: "draft" })

    await makeLineItem({ proposalId: proposal.id })

    const before = await readProposal()

    const result = await updateProposal({
      id: proposal.id,
      ...makeProposalInput({
        projectId: proposal.projectId,
        lineItems: [
          makeLineItemInput({ unitPrice: "90071992547409.91" }),
          makeLineItemInput({ unitPrice: "0.01" })
        ]
      })
    })

    expect(result).toEqual({ error: TOO_LARGE })
    expect(await readProposal()).toEqual(before)
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test.each(refusedDiscounts)(
    "refuses a new proposal with a discount of $typed on $part",
    async ({ overrides, message }) => {
      const { createProposal } = await import("../mutations")

      const project = await makeProject()

      const result = await createProposal(
        makeProposalInput({ projectId: project.id, ...overrides })
      )
      const [settingsRow] = await database.select().from(settings)

      expect(result).toEqual({ error: message })
      expect(await database.select().from(proposals)).toEqual([])
      expect(settingsRow?.nextProposalNumber).toBe(1)
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test.each(refusedDiscounts)(
    "keeps a draft as it was when it is saved with a discount of $typed on $part",
    async ({ overrides, message }) => {
      const { updateProposal } = await import("../mutations")

      const proposal = await makeProposal({ status: "draft" })

      await makeLineItem({ proposalId: proposal.id })

      const before = await readProposal()

      const result = await updateProposal({
        id: proposal.id,
        ...makeProposalInput({ projectId: proposal.projectId, ...overrides })
      })

      expect(result).toEqual({ error: message })
      expect(await readProposal()).toEqual(before)
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test.each([
    { currency: "JPY", typed: "500" },
    { currency: "KWD", typed: "1.250" }
  ])("stores a discount of $typed $currency and shows it again", async ({ currency, typed }) => {
    const { createProposal, updateProposal } = await import("../mutations")

    const project = await makeProject()
    const discount = { discountKind: "fixed", discountAmount: typed }

    const created = await createProposal(
      makeProposalInput({
        projectId: project.id,
        currency,
        ...discount,
        lineItems: [makeLineItemInput({ unitPrice: "9000", ...discount })]
      })
    )

    if ("error" in created) throw new Error(created.error)

    const { proposal: form } = created.data
    const saved = await updateProposal(form)
    const { proposal, lines } = await readProposal()

    expect(form).toMatchObject({ discountAmount: typed, lineItems: [{ discountAmount: typed }] })
    expect(saved).toEqual({ data: { proposal: form } })
    expect(proposal.discountAmountCents).toBe(toStoredAmount(typed, currency))
    expect(lines.map((line) => line.discountAmountCents)).toEqual([toStoredAmount(typed, currency)])
  })
})
