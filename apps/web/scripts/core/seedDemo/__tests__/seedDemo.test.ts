import { expect, test, vi } from "vitest"

import { escapeHtml } from "@remit/core"

import { resolveContractDisplayStatus } from "@/features/contracts/services"

import { blocksSchema } from "@/features/templates"
import { DEFAULT_PAGE_SETTINGS, validateLayout } from "@/features/templates/services"

import { parseSeedDemoArgs } from "../args"
import { DEFAULT_DEMO_SEED, DEFAULT_DEMO_SEED_SIZE } from "../inventory"
import { buildDemoSeedPlan } from "../plan"
import { formatSamplePreview } from "../runSeedDemo"

// Only `blocksSchema` is read from the barrel, which also re-exports the editor components and with
// them the server auth config. The feature's own schema module keeps the real schema without them.
vi.mock("@/features/templates", async () => await vi.importActual("@/features/templates/schemas"))

const OWNER_ID = "3fdd6b4f-71b8-4dbb-b5e2-5b626c08348c"

// Public tokens are the one field a seed does not determine, so they are stripped before the
// comparison rather than the comparison being loosened: everything else still has to match byte for
// byte, and a second field going random would fail here.
function withoutPublicTokens(plan: ReturnType<typeof buildDemoSeedPlan>): string {
  return JSON.stringify(plan, (key, value) => (key === "publicToken" ? undefined : value))
}

test("builds byte-identical plans when the same seed is used", () => {
  const first = buildDemoSeedPlan(42, OWNER_ID)
  const second = buildDemoSeedPlan(42, OWNER_ID)

  expect(withoutPublicTokens(first)).toBe(withoutPublicTokens(second))
  expect(first.counts.clients).toBe(6)
  expect(first.counts.projects).toBe(11)
  expect(first.counts.invoices).toBe(6)
  expect(first.timeEntries[0]?.userId).toBe(OWNER_ID)
})

test("gives every seeded client its contacts, one of them primary", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID)

  const perClient = new Map<string, typeof plan.clientContacts>()

  for (const contact of plan.clientContacts) {
    perClient.set(contact.clientId, [...(perClient.get(contact.clientId) ?? []), contact])
  }

  expect(perClient.size).toBe(plan.counts.clients)

  for (const contacts of perClient.values()) {
    expect(contacts.filter((contact) => contact.isPrimary)).toHaveLength(1)
  }
})

// 8 hours at 89.0625 are 712.50, and only they are taxed: 23 % of them is 163.875.
test("prices the first invoice from its lines, each taxed at its own rate", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID)

  const [invoice] = plan.invoices
  const lines = plan.lineItems.filter((line) => line.invoiceId === invoice?.id)

  expect(lines).toMatchObject([
    { unitPrice: "89.0625", subtotalCents: 71_250, taxAmountCents: 16_388, totalCents: 87_638 },
    { unitPrice: "237.5", subtotalCents: 23_750, taxAmountCents: 0, totalCents: 23_750 }
  ])
  expect(invoice).toMatchObject({
    currency: "USD",
    subtotalCents: 95_000,
    taxAmountCents: 16_388,
    totalCents: 111_388
  })
})

test("states the money of its first rows in major units", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID)

  expect(plan.projects[0]).toMatchObject({ budgetCents: 450_000, hourlyRateCents: 9_500 })
  expect(plan.projects[1]).toMatchObject({ budgetCents: 535_000, hourlyRateCents: 11_000 })
  expect(plan.expenses.slice(0, 2).map((expense) => expense.amountCents)).toEqual([4_500, 7_700])
  expect(plan.recurringInvoices[0]?.overageRateCents).toBe(12_500)
})

test("pays every paid invoice in full, and no other", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID, "large")

  const paid = new Map(plan.payments.map((payment) => [payment.invoiceId, payment.amountCents]))

  expect(paid.size).toBe(plan.payments.length)

  for (const invoice of plan.invoices) {
    expect(paid.get(invoice.id)).toBe(invoice.status === "paid" ? invoice.totalCents : undefined)
    expect(invoice.amountPaidCents).toBe(invoice.status === "paid" ? invoice.totalCents : 0)
  }
})

test("shows amounts in the format of the client's locale", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID)

  expect(formatSamplePreview(plan)).toContain("$4,500.00 budget")
  expect(formatSamplePreview(plan)).toContain("$1,113.88 due")
})

test("gives every contract blocks the app reads, inside the page of a contract", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID, "large")

  expect(plan.contracts).toHaveLength(8)

  for (const contract of plan.contracts) {
    const blocks = blocksSchema.parse(contract.blocks)

    expect(blocks).toEqual(contract.blocks)
    expect(blocks.length).toBeGreaterThan(0)
    expect(new Set(blocks.map((block) => block.id)).size).toBe(blocks.length)
    expect(validateLayout(blocks, DEFAULT_PAGE_SETTINGS, "contract")).toEqual({ valid: true })
  }
})

test("escapes the title a contract prints when the client name has an apostrophe", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID, "small", { clients: 300 })
  const contract = plan.contracts.find(({ title }) => title.includes("'"))

  if (!contract) throw new Error("Expected a seeded client name with an apostrophe")

  expect(contract.blocks[0]).toMatchObject({ content: { html: escapeHtml(contract.title) } })
})

test("shows one contract as expired without storing the status", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID, "medium")

  const displayed = plan.contracts.map((contract) =>
    resolveContractDisplayStatus(contract.status, contract.effectiveUntil, plan.baseDate)
  )

  expect(plan.contracts.map((contract) => contract.status)).toEqual([
    "sent",
    "draft",
    "signed",
    "sent"
  ])
  expect(displayed).toEqual(["sent", "draft", "signed", "expired"])
})

test("closes the window of every expired contract after its issue and before the base date", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID, "small", { clients: 300 })

  const expired = plan.contracts.filter(
    (contract) =>
      resolveContractDisplayStatus(contract.status, contract.effectiveUntil, plan.baseDate) ===
      "expired"
  )

  expect(expired).toHaveLength(25)

  for (const { issuedAt, effectiveFrom, effectiveUntil } of expired) {
    expect(issuedAt?.getTime()).toBeLessThan(effectiveFrom.getTime())
    expect(effectiveFrom.getTime()).toBeLessThan(effectiveUntil?.getTime() ?? 0)
    expect(effectiveUntil?.getTime()).toBeLessThan(plan.baseDate.getTime())
  }
})

test.each([
  ["medium", {}],
  ["large", {}],
  ["small", { clients: 300 }]
] as const)(
  "issues no contract before its creation or its proposal when the plan is %s %o",
  (size, overrides) => {
    const plan = buildDemoSeedPlan(42, OWNER_ID, size, overrides)

    const proposalIssueDates = new Map(
      plan.proposals.map((proposal) => [proposal.id, proposal.issuedAt])
    )
    const incoherent = plan.contracts.filter(({ proposalId, createdAt, issuedAt }) => {
      const proposalIssuedAt = proposalId ? proposalIssueDates.get(proposalId) : null

      return (
        issuedAt !== null &&
        (createdAt > issuedAt || (proposalIssuedAt != null && proposalIssuedAt > issuedAt))
      )
    })

    expect(plan.contracts.length).toBeGreaterThan(0)
    expect(incoherent.map((contract) => contract.number)).toEqual([])
  }
)

test("scales deterministic plans when a larger seed size is used", () => {
  const medium = buildDemoSeedPlan(42, OWNER_ID, "medium")
  const large = buildDemoSeedPlan(42, OWNER_ID, "large")

  expect(medium.counts.clients).toBe(12)
  expect(medium.counts.projects).toBe(22)
  expect(medium.counts.invoices).toBe(12)
  expect(medium.counts.line_items).toBe(46)
  expect(large.counts.clients).toBe(24)
  expect(large.counts.projects).toBe(44)
  expect(large.counts.invoices).toBe(24)
  expect(large.counts.line_items).toBe(92)
})

test("builds custom-sized plans for stress-test data", () => {
  const plan = buildDemoSeedPlan(42, OWNER_ID, "small", {
    clients: 1000,
    projects: 4000,
    invoices: 20000
  })

  expect(plan.size).toBe("custom")
  expect(plan.counts.clients).toBe(1000)
  expect(plan.counts.projects).toBe(4000)
  expect(plan.counts.invoices).toBe(20000)
  expect(plan.counts.line_items).toBe(46934)
}, 15_000)

test("builds different deterministic identifiers when the seed changes", () => {
  const first = buildDemoSeedPlan(42, OWNER_ID)
  const second = buildDemoSeedPlan(43, OWNER_ID)

  expect(first.clients[0]?.id).not.toBe(second.clients[0]?.id)
})

test("mints a fresh public token on every plan built from the same seed", () => {
  const first = buildDemoSeedPlan(42, OWNER_ID)
  const second = buildDemoSeedPlan(42, OWNER_ID)

  expect(first.invoices[0]?.publicToken).not.toBe(second.invoices[0]?.publicToken)
  expect(first.proposals[0]?.publicToken).not.toBe(second.proposals[0]?.publicToken)
  expect(first.contracts[0]?.publicToken).not.toBe(second.contracts[0]?.publicToken)
})

test("parses supported CLI flags", () => {
  const parsed = parseSeedDemoArgs([
    "--dry-run",
    "--yes",
    "--reseed",
    "--seed",
    "42",
    "--size",
    "large"
  ])

  expect(parsed).toEqual({
    data: {
      countOverrides: {},
      dryRun: true,
      help: false,
      reseed: true,
      seed: 42,
      size: "large",
      yes: true
    }
  })
})

test("parses numeric seed count overrides", () => {
  const parsed = parseSeedDemoArgs(["--size", "1000", "--projects", "4000", "--invoices", "20000"])

  expect(parsed).toEqual({
    data: {
      countOverrides: {
        clients: 1000,
        projects: 4000,
        invoices: 20000
      },
      dryRun: false,
      help: false,
      reseed: false,
      seed: DEFAULT_DEMO_SEED,
      size: DEFAULT_DEMO_SEED_SIZE,
      yes: false
    }
  })
})

test("rejects unsupported seed sizes", () => {
  const parsed = parseSeedDemoArgs(["--size", "huge"])

  expect(parsed).toEqual({
    error: "--size must be one of small, medium, large or a client count from 1 to 1000."
  })
})

test("rejects count overrides above the configured maximum", () => {
  const parsed = parseSeedDemoArgs(["--invoices", "20001"])

  expect(parsed).toEqual({
    error: "--invoices must be an integer from 0 to 20000."
  })
})

test("uses the default seed when no seed flag is provided", () => {
  const parsed = parseSeedDemoArgs([])

  expect(parsed).toEqual({
    data: {
      countOverrides: {},
      dryRun: false,
      help: false,
      reseed: false,
      seed: DEFAULT_DEMO_SEED,
      size: DEFAULT_DEMO_SEED_SIZE,
      yes: false
    }
  })
})
