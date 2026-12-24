import { asc, count, eq } from "drizzle-orm"

import { afterEach, expect, test, vi } from "vitest"

import * as schema from "@/database/schema"
import {
  auditLogs,
  clients,
  contractSignatures,
  invoices,
  lineItems,
  members,
  organizations,
  recurringInvoices,
  settings,
  taxRates,
  users
} from "@/database/schema"

import { database } from "@/tests/integration/database"

import { runSeedDemo } from "../runSeedDemo"

type GenerateHandler = (payload: {
  recurringInvoiceId: string
  occurrenceKey: string
}) => Promise<void>

const mocks = vi.hoisted(() => ({
  registerJobHandler: vi.fn()
}))

// The seed queues nothing. The queue is stubbed for the one test that raises an invoice, which
// takes the job's handler from its registration instead of through a worker.
vi.mock("@/lib/jobs", () => ({
  enqueueJob: vi.fn(),
  registerJobHandler: mocks.registerJobHandler
}))

const ownerUserId = "11111111-1111-4111-8111-111111111111"
const organizationId = "22222222-2222-4222-8222-222222222222"

afterEach(() => {
  vi.useRealTimers()
})

test("makes no database writes when dry-run is used", async () => {
  await createOwner()

  const result = await runSeedDemo(database, schema, {
    countOverrides: {},
    dryRun: true,
    help: false,
    reseed: false,
    seed: 42,
    size: "small",
    yes: true
  })

  expect(result.wrote).toBe(false)
  expect(await tableCount(clients)).toBe(0)
  expect(await tableCount(settings)).toBe(0)
  expect(await tableCount(taxRates)).toBe(0)
})

test("refuses to seed over existing domain rows without reseed", async () => {
  await createOwner()

  await runSeedDemo(database, schema, {
    countOverrides: {},
    dryRun: false,
    help: false,
    reseed: false,
    seed: 42,
    size: "small",
    yes: true
  })

  await expect(
    runSeedDemo(database, schema, {
      countOverrides: {},
      dryRun: false,
      help: false,
      reseed: false,
      seed: 42,
      size: "small",
      yes: true
    })
  ).rejects.toThrow(/clients \(6\)/)

  expect(await tableCount(clients)).toBe(6)
  expect(await tableCount(settings)).toBe(1)
})

test("replaces domain data with reseed even when a contract has been signed", async () => {
  await createOwner()

  await runSeedDemo(database, schema, {
    countOverrides: {},
    dryRun: false,
    help: false,
    reseed: false,
    seed: 42,
    size: "small",
    yes: true
  })

  const contract = await database.query.contracts.findFirst()

  if (!contract) throw new Error("Expected the first seed run to create a contract")

  await database.insert(contractSignatures).values({
    contractId: contract.id,
    signerName: "Signer",
    signerEmail: "signer@example.test",
    consentText: "I agree",
    ipAddress: "203.0.113.10",
    userAgent: "vitest"
  })

  const result = await runSeedDemo(database, schema, {
    countOverrides: {},
    dryRun: false,
    help: false,
    reseed: true,
    seed: 42,
    size: "small",
    yes: true
  })

  expect(result.wrote).toBe(true)
  expect(await tableCount(contractSignatures)).toBe(0)
  expect(await tableCount(clients)).toBe(6)
})

test("records the seed as the seed-demo command acting from the host", async () => {
  await createOwner()

  await runSeedDemo(database, schema, {
    countOverrides: {},
    dryRun: false,
    help: false,
    reseed: false,
    seed: 42,
    size: "small",
    yes: true
  })

  const entries = await database
    .select({
      actorType: auditLogs.actorType,
      actorId: auditLogs.actorId,
      authMethod: auditLogs.authMethod,
      targetEntityType: auditLogs.targetEntityType
    })
    .from(auditLogs)
    .where(eq(auditLogs.event, "instance.seed_demo.completed"))

  expect(entries).toEqual([
    {
      actorType: "host_cli",
      actorId: "remit:seed-demo",
      authMethod: "host_shell",
      targetEntityType: "instance"
    }
  ])
})

// The first two active schedules of the medium seed are due on 26 February and 27 April 2026.
test("seeds active schedules that raise their invoice when they are due", async () => {
  await createOwner()

  await runSeedDemo(database, schema, {
    countOverrides: {},
    dryRun: false,
    help: false,
    reseed: false,
    seed: 42,
    size: "medium",
    yes: true
  })

  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-05-01T09:00:00.000Z"))

  const generate = await getGenerateHandler()
  const schedules = await database
    .select({ id: recurringInvoices.id })
    .from(recurringInvoices)
    .where(eq(recurringInvoices.status, "active"))
    .orderBy(asc(recurringInvoices.nextRunAt))

  for (const schedule of schedules) {
    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-05-01" })
  }

  const lines = await database
    .select({
      recurringInvoiceId: invoices.recurringInvoiceId,
      description: lineItems.description,
      quantity: lineItems.quantity,
      unitPrice: lineItems.unitPrice,
      invoiceTotalCents: invoices.totalCents
    })
    .from(lineItems)
    .innerJoin(invoices, eq(invoices.id, lineItems.invoiceId))
    .innerJoin(recurringInvoices, eq(recurringInvoices.id, invoices.recurringInvoiceId))
    .orderBy(asc(invoices.totalCents))

  expect(lines).toEqual([
    {
      recurringInvoiceId: schedules[0]?.id,
      description: "Retainer services",
      quantity: "1.000000",
      unitPrice: "2400.0000000000",
      invoiceTotalCents: 240_000
    },
    {
      recurringInvoiceId: schedules[1]?.id,
      description: "Retainer services",
      quantity: "1.000000",
      unitPrice: "3900.0000000000",
      invoiceTotalCents: 390_000
    }
  ])
})

async function getGenerateHandler(): Promise<GenerateHandler> {
  await import("@/features/recurringInvoices/jobs")

  const call = mocks.registerJobHandler.mock.calls.find(
    ([name]) => name === "recurring.invoice.generate"
  )

  if (!call) throw new Error("recurring.invoice.generate handler was not registered")

  return call[1] as GenerateHandler
}

async function createOwner(): Promise<void> {
  await database.insert(users).values({
    id: ownerUserId,
    name: "Owner User",
    email: "owner@example.test",
    emailVerified: true,
    twoFactorEnabled: true,
    mustChangePassword: false
  })

  await database.insert(organizations).values({
    id: organizationId,
    name: "Owner Organization",
    slug: "owner-organization"
  })

  await database.insert(members).values({
    userId: ownerUserId,
    organizationId,
    role: "owner"
  })
}

async function tableCount(
  table: typeof clients | typeof contractSignatures | typeof settings | typeof taxRates
): Promise<number> {
  const [row] = await database.select({ value: count() }).from(table)

  return row?.value ?? 0
}
