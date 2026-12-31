import { eq } from "drizzle-orm"

import { beforeEach, expect, test, vi } from "vitest"

import { auditLogs } from "@/database/schema"

import { makeProject, makeProposal, makeSettings, makeUser } from "@/tests/factories"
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

const ownerId = "00000000-0000-4000-8000-000000000b11"
const ownerEmail = "owner-proposal-audit-currency@example.com"

function makeProposalInput(overrides: { projectId: string | null; currency: string }) {
  return {
    clientId: "",
    templateId: "",
    validUntil: "",
    notes: "",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    lineItems: [
      {
        description: "Discovery workshop",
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

beforeEach(async () => {
  vi.clearAllMocks()

  await makeUser({ id: ownerId, email: ownerEmail })
  await makeSettings()

  mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
  mocks.getSession.mockResolvedValue({
    session: { id: "session-proposal-audit-currency-owner" },
    user: { id: ownerId, email: ownerEmail }
  })
  mocks.getCurrentRole.mockResolvedValue("owner")
})

test("names the currency of the total in the entry of a create", async () => {
  const { createProposal } = await import("../mutations")

  const project = await makeProject()

  const result = await createProposal(makeProposalInput({ projectId: project.id, currency: "JPY" }))

  const [entry] = await database
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.event, "proposal.created"))

  expect("data" in result).toBe(true)
  expect(entry?.metadata).toMatchObject({
    totalCents: toStoredAmount("1000", "JPY"),
    currency: "JPY"
  })
})

test("names the new currency in the entry of an update that changes it", async () => {
  const { updateProposal } = await import("../mutations")

  const proposal = await makeProposal({ currency: "EUR" })

  const result = await updateProposal({
    id: proposal.id,
    ...makeProposalInput({ projectId: proposal.projectId, currency: "JPY" })
  })

  const [entry] = await database
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.event, "proposal.updated"))

  expect("data" in result).toBe(true)
  expect(entry?.metadata).toMatchObject({
    totalCents: toStoredAmount("1000", "JPY"),
    currency: "JPY"
  })
})
