import { asc, eq } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { UnsafeAmountError } from "@remit/core"

import { auditLogs, invoices, lineItems, recurringInvoices, timeEntries } from "@/database/schema"

import {
  makeClient,
  makeProject,
  makeRecurringInvoice,
  makeSettings,
  makeTimeEntry
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { holdTransaction, waitForBlockedConnections } from "@/tests/integration/heldTransactions"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  enqueueJob: vi.fn(),
  registerJobHandler: vi.fn(),
  loggerError: vi.fn()
}))

// The queue is stubbed at the module boundary rather than dialled: these tests exercise the handler
// body, and a real Redis round trip would eat the 30s budget without testing anything the worker
// does not already prove at startup.
vi.mock("@/lib/jobs", () => ({
  enqueueJob: mocks.enqueueJob,
  registerJobHandler: mocks.registerJobHandler
}))

vi.mock("@/lib/events", () => ({
  emit: mocks.emit
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const BLUEPRINT = [
  {
    description: "Monthly retainer",
    unit: null,
    quantity: "1",
    unitPrice: "1500",
    taxRateId: null,
    taxPercentage: "0",
    discountType: null,
    discountPercentage: null,
    discountAmountCents: null
  }
]

type GenerateHandler = (payload: {
  recurringInvoiceId: string
  occurrenceKey: string
}) => Promise<void>

// Cached across tests because registration is a module-load side effect: the module is imported once
// for the whole file, and `vi.clearAllMocks()` in `beforeEach` wipes the recorded registration call
// that every later test would otherwise look for.
let generateHandler: GenerateHandler | null = null

// The test reaches the handler through the same registry the worker uses, rather than exporting it
// from `jobs.ts` purely to be testable.
async function getGenerateHandler(): Promise<GenerateHandler> {
  if (generateHandler) return generateHandler

  await import("../jobs")

  const call = mocks.registerJobHandler.mock.calls.find(
    ([name]) => name === "recurring.invoice.generate"
  )

  if (!call) throw new Error("recurring.invoice.generate handler was not registered")

  generateHandler = call[1] as GenerateHandler

  return generateHandler
}

async function countInvoicesFor(recurringInvoiceId: string): Promise<number> {
  const rows = await database
    .select({ id: invoices.id })
    .from(invoices)
    .where(eq(invoices.recurringInvoiceId, recurringInvoiceId))

  return rows.length
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-08-05T09:00:00.000Z"))

  await makeSettings({ invoicePrefix: "INV-", nextInvoiceNumber: 1, numberPaddingWidth: 4 })
})

describe("generation", () => {
  test("creates one invoice from the blueprint and advances the schedule", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      cadence: "monthly",
      cadenceDay: 5,
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [invoice] = await database
      .select()
      .from(invoices)
      .where(eq(invoices.recurringInvoiceId, schedule.id))

    expect(invoice).toMatchObject({ status: "draft", totalCents: 150_000, currency: "EUR" })

    const [updated] = await database
      .select()
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, schedule.id))

    expect(updated).toMatchObject({ occurrencesGenerated: 1, status: "active" })
    expect(updated?.nextRunAt.toISOString()).toBe("2026-09-05T00:00:00.000Z")
    expect(updated?.lastRunAt?.toISOString()).toBe("2026-08-05T00:00:00.000Z")
  })

  test("generates in the schedule's currency when that currency has been withdrawn", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      currency: "BGN",
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [invoice] = await database.select().from(invoices)

    expect(invoice).toMatchObject({ recurringInvoiceId: schedule.id, currency: "BGN" })
  })

  test("writes the blueprint lines onto the invoice", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [invoice] = await database
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.recurringInvoiceId, schedule.id))

    const lines = await database
      .select()
      .from(lineItems)
      .where(eq(lineItems.invoiceId, invoice?.id ?? ""))

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      description: "Monthly retainer",
      unitPrice: "1500.0000000000",
      totalCents: 150_000
    })
  })

  // 0.0042 × 12,345 is 51.849.
  test("invoices a price below a cent", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: [{ ...BLUEPRINT[0], quantity: "12345", unitPrice: "0.0042" }]
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [invoice] = await database.select().from(invoices)
    const [line] = await database.select().from(lineItems)

    expect(invoice?.totalCents).toBe(5185)
    expect(line).toMatchObject({
      quantity: "12345.000000",
      unitPrice: "0.0042000000",
      totalCents: 5185
    })
  })

  test("prices the decimals of the blueprint without losing a cent", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: [
        { ...BLUEPRINT[0], quantity: "0.29", unitPrice: "0.50" },
        {
          ...BLUEPRINT[0],
          quantity: "1.5",
          unitPrice: "100",
          taxPercentage: "5.5",
          discountType: "percentage",
          discountPercentage: "12.5"
        }
      ]
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [invoice] = await database.select().from(invoices)
    const lines = await database.select().from(lineItems).orderBy(asc(lineItems.position))

    // 0.29 × 0.50 is 0.145. 1.5 × 100.00 less 12.5 % is 131.25, whose tax at 5.5 % is 7.21875.
    expect(lines).toEqual([
      expect.objectContaining({ quantity: "0.290000", totalCents: 15 }),
      expect.objectContaining({
        quantity: "1.500000",
        discountPercentage: "12.500000",
        taxPercentageSnapshot: "5.500000",
        subtotalCents: 13_125,
        taxAmountCents: 722,
        totalCents: 13_847
      })
    ])
    expect(invoice?.totalCents).toBe(13_862)
  })

  test.each([
    { currency: "JPY", price: "500", unitPrice: "500.0000000000" },
    { currency: "KWD", price: "1.250", unitPrice: "1.2500000000" }
  ])("prices a line at the $price $currency its schedule states", async (sample) => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      currency: sample.currency,
      lineItemsBlueprint: [{ ...BLUEPRINT[0], unitPrice: sample.price }]
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [line] = await database.select().from(lineItems)

    expect(line).toMatchObject({
      unitPrice: sample.unitPrice,
      totalCents: toStoredAmount(sample.price, sample.currency)
    })
  })

  test("writes nothing when the amounts are too large to hold", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: [{ ...BLUEPRINT[0], quantity: "2", unitPrice: "90071992547409.91" }]
    })

    const generate = await getGenerateHandler()

    await expect(
      generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })
    ).rejects.toThrow(UnsafeAmountError)

    const [stored] = await database.select().from(recurringInvoices)

    expect(await countInvoicesFor(schedule.id)).toBe(0)
    expect(stored?.occurrencesGenerated).toBe(0)
  })

  test("issues the invoice as sent when the schedule auto-sends", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      autoSend: true,
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [invoice] = await database
      .select()
      .from(invoices)
      .where(eq(invoices.recurringInvoiceId, schedule.id))

    expect(invoice?.status).toBe("sent")
    expect(invoice?.issueDate?.toISOString()).toBe("2026-08-05T00:00:00.000Z")
  })

  test("enqueues the PDF render for the generated invoice", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    expect(mocks.enqueueJob).toHaveBeenCalledWith(
      "invoice.pdf.render",
      expect.objectContaining({ invoiceId: expect.any(String) })
    )
  })

  test("emits recurring.invoice_generated with the occurrence index", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    expect(mocks.emit).toHaveBeenCalledWith(
      "recurring.invoice_generated",
      expect.objectContaining({ recurringInvoiceId: schedule.id, occurrence: 1 })
    )
  })

  test("writes the audit entry as the generating job", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const entries = await database
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetEntityId, schedule.id))

    expect(entries).toEqual([
      expect.objectContaining({
        event: "recurring_invoice.generated",
        actorType: "system",
        actorId: "recurring.invoice.generate",
        onBehalfOfId: null
      })
    ])
  })

  test("names the currency of the generated invoice in the audit entry", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      currency: "JPY",
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [entry] = await database
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.event, "recurring_invoice.generated"))

    expect(entry?.metadata).toMatchObject({
      totalCents: toStoredAmount("1500", "JPY"),
      currency: "JPY"
    })
  })
})

describe("idempotency", () => {
  // The guard this asserts is `next_run_at`, not the BullMQ job id: the second call re-reads a row
  // whose run date has already moved past this occurrence and writes nothing.
  test("does not generate a second invoice when the same occurrence runs again", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })
    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    expect(await countInvoicesFor(schedule.id)).toBe(1)

    const [updated] = await database
      .select({ occurrencesGenerated: recurringInvoices.occurrencesGenerated })
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, schedule.id))

    expect(updated?.occurrencesGenerated).toBe(1)
  })

  test("does not generate for a schedule that is not yet due", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 8, 5)),
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-09-05" })

    expect(await countInvoicesFor(schedule.id)).toBe(0)
  })

  test.each(["paused", "cancelled", "completed"] as const)(
    "does not generate for a %s schedule",
    async (status) => {
      const schedule = await makeRecurringInvoice({
        nextRunAt: new Date(Date.UTC(2026, 7, 5)),
        status,
        lineItemsBlueprint: BLUEPRINT
      })

      const generate = await getGenerateHandler()

      await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

      expect(await countInvoicesFor(schedule.id)).toBe(0)
    }
  )

  test("skips a schedule whose blueprint is empty rather than billing nothing", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      lineItemsBlueprint: []
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    expect(await countInvoicesFor(schedule.id)).toBe(0)
    expect(mocks.loggerError).toHaveBeenCalled()
  })
})

test("fails, for a retry to find the client, when the schedule moves to another one", async () => {
  const other = await makeClient()
  const schedule = await makeRecurringInvoice({
    nextRunAt: new Date(Date.UTC(2026, 7, 5)),
    lineItemsBlueprint: BLUEPRINT
  })
  const generate = await getGenerateHandler()
  const payload = { recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" }
  const move = await holdTransaction((transaction) =>
    transaction
      .update(recurringInvoices)
      .set({ clientId: other.id })
      .where(eq(recurringInvoices.id, schedule.id))
  )
  const generating = generate(payload)

  generating.catch(() => undefined)

  try {
    await waitForBlockedConnections(1)
  } finally {
    await move.commit()
  }

  await expect(generating).rejects.toThrow("moved to another client")
  expect(await countInvoicesFor(schedule.id)).toBe(0)

  await generate(payload)

  const [invoice] = await database.select().from(invoices)

  expect(invoice?.clientId).toBe(other.id)
})

describe("end conditions", () => {
  test("completes the schedule after its final occurrence", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      endAfterCount: 1,
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [updated] = await database
      .select({ status: recurringInvoices.status })
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, schedule.id))

    expect(updated?.status).toBe("completed")
    expect(await countInvoicesFor(schedule.id)).toBe(1)
  })

  test("completes without generating when the end date has already passed", async () => {
    const schedule = await makeRecurringInvoice({
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      endByDate: new Date(Date.UTC(2026, 6, 31)),
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [updated] = await database
      .select({ status: recurringInvoices.status })
      .from(recurringInvoices)
      .where(eq(recurringInvoices.id, schedule.id))

    expect(updated?.status).toBe("completed")
    expect(await countInvoicesFor(schedule.id)).toBe(0)
  })
})

describe("retainer", () => {
  test("bills nothing extra while the pool covers the hours worked", async () => {
    const client = await makeClient()
    const project = await makeProject({ clientId: client.id })

    const schedule = await makeRecurringInvoice({
      clientId: client.id,
      projectId: project.id,
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      includedHours: 10,
      overageRateCents: 8500,
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const [invoice] = await database
      .select({ id: invoices.id, totalCents: invoices.totalCents })
      .from(invoices)
      .where(eq(invoices.recurringInvoiceId, schedule.id))

    const lines = await database
      .select({ id: lineItems.id })
      .from(lineItems)
      .where(eq(lineItems.invoiceId, invoice?.id ?? ""))

    expect(lines).toHaveLength(1)
    expect(invoice?.totalCents).toBe(150_000)
  })

  test("bills the hours beyond the pool at the quantity the line shows", async () => {
    const client = await makeClient()
    const project = await makeProject({ clientId: client.id })

    // Twenty minutes, a third of an hour.
    await makeTimeEntry({ projectId: project.id, durationSeconds: 1200 })

    const schedule = await makeRecurringInvoice({
      clientId: client.id,
      projectId: project.id,
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      includedHours: 0,
      overageRateCents: 8500,
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const lines = await database.select().from(lineItems).orderBy(asc(lineItems.position))
    const [invoice] = await database.select().from(invoices)

    expect(lines).toEqual([
      expect.objectContaining({ description: "Monthly retainer" }),
      expect.objectContaining({
        quantity: "0.330000",
        unitPrice: "85.0000000000",
        totalCents: 2805
      })
    ])
    expect(invoice?.totalCents).toBe(152_805)
  })

  test("adds no line when the pool is exceeded by less than the quantity can show", async () => {
    const project = await makeProject()

    await makeTimeEntry({ projectId: project.id, durationSeconds: 3600 })

    const entry = await makeTimeEntry({ projectId: project.id, durationSeconds: 10 })
    const schedule = await makeRecurringInvoice({
      clientId: project.clientId,
      projectId: project.id,
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      includedHours: 1,
      overageRateCents: 8500,
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    const lines = await database.select().from(lineItems)
    const [invoice] = await database.select().from(invoices)
    const [stamped] = await database.select().from(timeEntries).where(eq(timeEntries.id, entry.id))

    expect(lines).toEqual([expect.objectContaining({ description: "Monthly retainer" })])
    expect(invoice?.totalCents).toBe(150_000)
    expect(stamped?.invoicedInId).toBe(invoice?.id)
    expect(mocks.emit).toHaveBeenCalledWith(
      "retainer.pool_exhausted",
      expect.objectContaining({ includedHours: 1, consumedHours: expect.closeTo(1.00278, 5) })
    )
  })

  test("emits retainer.pool_exhausted when the pool is used up", async () => {
    const client = await makeClient()
    const project = await makeProject({ clientId: client.id })

    const schedule = await makeRecurringInvoice({
      clientId: client.id,
      projectId: project.id,
      nextRunAt: new Date(Date.UTC(2026, 7, 5)),
      includedHours: 0,
      overageRateCents: 8500,
      lineItemsBlueprint: BLUEPRINT
    })

    const generate = await getGenerateHandler()

    await generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })

    expect(mocks.emit).toHaveBeenCalledWith(
      "retainer.pool_exhausted",
      expect.objectContaining({ recurringInvoiceId: schedule.id, includedHours: 0 })
    )
  })
})
