import { and, eq, isNull, ne, sql } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, creditNotes, invoices, settings } from "@/database/schema"
import { StoredAmountError } from "@/database/storedAmount"

import { makeCreditNote, makeInvoice, makeSettings } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { holdTransaction, waitForBlockedConnections } from "@/tests/integration/heldTransactions"
import { storeUnreadableAmount } from "@/tests/integration/unreadableAmounts"

import { getInvoiceDetail } from "../queries"
import { lateFeeAuditMetadataSchema } from "../schemas"

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  enqueueJob: vi.fn(),
  registerJobHandler: vi.fn(),
  loggerError: vi.fn(),
  loggerWarn: vi.fn()
}))

// Stubbed at the module boundary, like `features/recurringInvoices/__tests__/generation.integration
// .test.ts`: the sweep is reached through the same registry the worker registers into, so what is
// exercised here is the handler body against real Postgres. That a `JobMap` entry has a registered
// handler at all is proved once, for every job, by `lib/jobs/__tests__/jobCatalog.integration.test.ts`.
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
    warn: mocks.loggerWarn
  }
}))

type SweepHandler = () => Promise<void>

type Writer = Pick<typeof database, "insert" | "update">

let sweepHandler: SweepHandler | null = null

async function getOverdueSweep(): Promise<SweepHandler> {
  if (sweepHandler) return sweepHandler

  await import("../jobs")

  const call = mocks.registerJobHandler.mock.calls.find(
    ([name]) => name === "invoice.overdue.sweep"
  )

  if (!call) throw new Error("invoice.overdue.sweep handler was not registered")

  sweepHandler = call[1] as SweepHandler

  return sweepHandler
}

async function makeOverdueInvoice(overrides?: {
  currency?: string
  totalCents?: number
  amountPaidCents?: number
}) {
  return await makeInvoice({
    status: "sent",
    currency: overrides?.currency ?? "EUR",
    issueDate: new Date(Date.UTC(2026, 6, 1)),
    dueDate: new Date(Date.UTC(2026, 6, 15)),
    subtotalCents: overrides?.totalCents ?? 100_000,
    totalCents: overrides?.totalCents ?? 100_000,
    amountPaidCents: overrides?.amountPaidCents ?? 0
  })
}

async function enablePercentagePolicy(overrides?: {
  lateFeePercentage?: string
  lateFeeGraceDays?: number
  lateFeeMaxCents?: number | null
}) {
  await makeSettings({
    lateFeeEnabled: true,
    lateFeeType: "percentage",
    lateFeePercentage: overrides?.lateFeePercentage ?? "5.00",
    lateFeeGraceDays: overrides?.lateFeeGraceDays ?? 0,
    lateFeeMaxCents: overrides?.lateFeeMaxCents ?? null
  })
}

async function enableFixedPolicy(defaultCurrency = "EUR") {
  await makeSettings({
    defaultCurrency,
    lateFeeEnabled: true,
    lateFeeType: "fixed",
    lateFeeAmountCents: 4_000
  })
}

async function readInvoice(invoiceId: string) {
  const [row] = await database.select().from(invoices).where(eq(invoices.id, invoiceId))

  return row ?? null
}

async function countLateFeeAudits(invoiceId: string): Promise<number> {
  const rows = await database
    .select({ seq: auditLogs.seq })
    .from(auditLogs)
    .where(
      and(eq(auditLogs.event, "invoice.late_fee.applied"), eq(auditLogs.targetEntityId, invoiceId))
    )

  return rows.length
}

async function readLateFeeMetadata(invoiceId: string): Promise<unknown> {
  const [entry] = await database
    .select({ metadata: auditLogs.metadata })
    .from(auditLogs)
    .where(
      and(eq(auditLogs.event, "invoice.late_fee.applied"), eq(auditLogs.targetEntityId, invoiceId))
    )

  return entry?.metadata
}

async function expectSkipped(invoiceId: string, reason: string, totalCents = 100_000) {
  expect(await readInvoice(invoiceId)).toMatchObject({ lateFeeCents: null, totalCents })
  expect(await countLateFeeAudits(invoiceId)).toBe(0)
  expect(mocks.enqueueJob).not.toHaveBeenCalledWith("invoice.pdf.render", { invoiceId })
  expect(mocks.loggerWarn).toHaveBeenCalledWith(
    { action: "applyLateFees", reason, invoiceIds: [invoiceId] },
    "Late fee not charged"
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-08-01T02:15:00.000Z"))
})

describe("late fee application", () => {
  test("charges nothing on a freshly migrated instance that has configured no policy", async () => {
    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    const [settingsRow] = await database.select().from(settings)

    expect(settingsRow).toBeUndefined()

    const charged = await readInvoice(invoice.id)

    expect(charged).toMatchObject({ lateFeeCents: null, totalCents: 100_000 })
  })

  test("charges nothing when a settings row exists with the policy left off", async () => {
    await makeSettings()

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    const charged = await readInvoice(invoice.id)

    expect(charged).toMatchObject({ lateFeeCents: null, totalCents: 100_000 })
  })

  test("charges the fee once and adds it into the invoice total", async () => {
    await enablePercentagePolicy()

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    const charged = await readInvoice(invoice.id)

    expect(charged).toMatchObject({ lateFeeCents: 5_000, totalCents: 105_000, status: "sent" })
  })

  test("charges nothing more when the sweep runs again the same night", async () => {
    await enablePercentagePolicy()

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()
    await sweep()

    const charged = await readInvoice(invoice.id)

    expect(charged).toMatchObject({ lateFeeCents: 5_000, totalCents: 105_000 })
    expect(await countLateFeeAudits(invoice.id)).toBe(1)
  })

  // `xmin` is the transaction that last wrote the invoice, and a trigger stamps the audit entry
  // with the one that inserted it.
  test("writes the audit entry in the transaction that charges the fee", async () => {
    await enablePercentagePolicy()

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    const charged = await database
      .select({ transaction: sql<string>`${invoices}.xmin::text` })
      .from(invoices)
      .where(eq(invoices.id, invoice.id))
    const audited = await database
      .select({ transaction: sql<string>`${auditLogs.txId}::xid::text` })
      .from(auditLogs)
      .where(eq(auditLogs.event, "invoice.late_fee.applied"))

    expect(audited).toEqual(charged)
  })

  test("charges nothing on an invoice that is already paid", async () => {
    await enablePercentagePolicy()

    const invoice = await makeInvoice({
      status: "paid",
      issueDate: new Date(Date.UTC(2026, 6, 1)),
      dueDate: new Date(Date.UTC(2026, 6, 15)),
      subtotalCents: 100_000,
      totalCents: 100_000,
      amountPaidCents: 100_000,
      paidAt: new Date(Date.UTC(2026, 6, 20))
    })

    const sweep = await getOverdueSweep()

    await sweep()

    const charged = await readInvoice(invoice.id)

    expect(charged).toMatchObject({ lateFeeCents: null, totalCents: 100_000 })
  })

  test("charges nothing on a draft", async () => {
    await enablePercentagePolicy()

    const invoice = await makeInvoice({
      status: "draft",
      dueDate: new Date(Date.UTC(2026, 6, 15)),
      subtotalCents: 100_000,
      totalCents: 100_000
    })

    const sweep = await getOverdueSweep()

    await sweep()

    const charged = await readInvoice(invoice.id)

    expect(charged?.lateFeeCents).toBeNull()
  })

  test("charges nothing while the invoice is inside the grace period", async () => {
    await enablePercentagePolicy({ lateFeeGraceDays: 30 })

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    const charged = await readInvoice(invoice.id)

    expect(charged?.lateFeeCents).toBeNull()
  })

  test("prices the fee on the outstanding balance of a partly paid invoice", async () => {
    await enablePercentagePolicy()

    const invoice = await makeOverdueInvoice({ amountPaidCents: 60_000 })

    const sweep = await getOverdueSweep()

    await sweep()

    const charged = await readInvoice(invoice.id)

    expect(charged).toMatchObject({ lateFeeCents: 2_000, totalCents: 102_000 })
  })

  test("records the policy and the days late in the audit entry", async () => {
    await enablePercentagePolicy({ lateFeeGraceDays: 3 })

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    const [entry] = await database
      .select({
        metadata: auditLogs.metadata,
        actorType: auditLogs.actorType,
        actorId: auditLogs.actorId,
        authMethod: auditLogs.authMethod
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.event, "invoice.late_fee.applied"),
          eq(auditLogs.targetEntityId, invoice.id)
        )
      )

    expect(entry).toMatchObject({
      actorType: "system",
      actorId: "invoice.overdue.sweep",
      authMethod: "none",
      metadata: {
        feeCents: 5_000,
        daysLate: 17,
        policy: { kind: "percentage", percentage: "5", graceDays: 3 }
      }
    })
  })

  test("records every decimal of a rate for the invoice detail to show", async () => {
    await enablePercentagePolicy({ lateFeePercentage: "1.234567" })

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    const metadata = await readLateFeeMetadata(invoice.id)

    expect(lateFeeAuditMetadataSchema.parse(metadata).policy).toEqual({
      kind: "percentage",
      percentage: "1.234567"
    })
  })

  test("records the currency of the invoice when a percentage fee is in another one", async () => {
    await enablePercentagePolicy()

    const invoice = await makeOverdueInvoice({ currency: "USD" })

    const sweep = await getOverdueSweep()

    await sweep()

    expect(await readLateFeeMetadata(invoice.id)).toEqual({
      clientId: invoice.clientId,
      feeCents: 5_000,
      currency: "USD",
      daysLate: 17,
      policy: { kind: "percentage", percentage: "5", graceDays: 0 }
    })
  })

  test("records the currency of the fee and of the policy when the fee is fixed", async () => {
    await enableFixedPolicy("JPY")

    const invoice = await makeOverdueInvoice({ currency: "JPY" })

    const sweep = await getOverdueSweep()

    await sweep()

    expect(await readLateFeeMetadata(invoice.id)).toEqual({
      clientId: invoice.clientId,
      feeCents: 4_000,
      currency: "JPY",
      daysLate: 17,
      policy: { kind: "fixed", amountCents: 4_000, currency: "JPY", graceDays: 0 }
    })
  })

  test("emits the late-fee event once the write has landed", async () => {
    await enablePercentagePolicy()

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    expect(mocks.emit).toHaveBeenCalledWith("invoice.late_fee_applied", {
      invoiceId: invoice.id,
      clientId: invoice.clientId,
      feeCents: 5_000,
      daysLate: 17
    })
  })

  test("leaves a waived fee waived when the sweep runs again", async () => {
    await enablePercentagePolicy()

    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    await database
      .update(invoices)
      .set({ lateFeeCents: 0, totalCents: 100_000 })
      .where(eq(invoices.id, invoice.id))

    await sweep()

    const charged = await readInvoice(invoice.id)

    expect(charged).toMatchObject({ lateFeeCents: 0, totalCents: 100_000 })
    expect(await countLateFeeAudits(invoice.id)).toBe(1)
  })

  test("charges a fixed fee only when the invoice is in the default currency", async () => {
    await enableFixedPolicy()

    const invoice = await makeOverdueInvoice()
    const otherInvoice = await makeOverdueInvoice({ currency: "USD" })

    const sweep = await getOverdueSweep()

    await sweep()

    expect(await readInvoice(invoice.id)).toMatchObject({
      lateFeeCents: 4_000,
      totalCents: 104_000
    })
    await expectSkipped(otherInvoice.id, "fixed_fee_other_currency")
  })

  test("charges a capped percentage only when the invoice is in the default currency", async () => {
    await enablePercentagePolicy({ lateFeeMaxCents: 2_500 })

    const invoice = await makeOverdueInvoice()
    const otherInvoice = await makeOverdueInvoice({ currency: "USD" })

    const sweep = await getOverdueSweep()

    await sweep()

    expect(await readInvoice(invoice.id)).toMatchObject({
      lateFeeCents: 2_500,
      totalCents: 102_500
    })
    await expectSkipped(otherInvoice.id, "capped_fee_other_currency")
  })

  test("charges a percentage with no cap when the invoice is in any currency", async () => {
    await enablePercentagePolicy()

    const invoice = await makeOverdueInvoice()
    const otherInvoice = await makeOverdueInvoice({ currency: "USD" })

    const sweep = await getOverdueSweep()

    await sweep()

    const charged = { lateFeeCents: 5_000, totalCents: 105_000 }

    expect(await readInvoice(invoice.id)).toMatchObject(charged)
    expect(await readInvoice(otherInvoice.id)).toMatchObject(charged)
    expect(mocks.loggerWarn).not.toHaveBeenCalled()
  })

  test("follows the currency of the instance rather than the euro", async () => {
    await enableFixedPolicy("USD")

    const invoice = await makeOverdueInvoice({ currency: "USD" })
    const otherInvoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    expect(await readInvoice(invoice.id)).toMatchObject({ lateFeeCents: 4_000 })
    await expectSkipped(otherInvoice.id, "fixed_fee_other_currency")
  })

  test("gives the invoice page a fixed fee in JPY as the policy states it", async () => {
    await enableFixedPolicy("JPY")

    const invoice = await makeOverdueInvoice({ currency: "JPY" })

    const sweep = await getOverdueSweep()

    await sweep()

    const detail = await getInvoiceDetail({ id: invoice.id })

    expect(detail).toMatchObject({
      currency: "JPY",
      totalCents: 104_000,
      lateFee: { feeCents: 4_000, policy: { kind: "fixed", amountCents: 4_000, currency: "JPY" } }
    })
  })

  test("names every skipped invoice on one log line when several share the reason", async () => {
    await enableFixedPolicy()

    const first = await makeOverdueInvoice({ currency: "USD" })
    const second = await makeOverdueInvoice({ currency: "JPY" })

    const sweep = await getOverdueSweep()

    await sweep()

    expect(mocks.loggerWarn).toHaveBeenCalledTimes(1)
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      {
        action: "applyLateFees",
        reason: "fixed_fee_other_currency",
        invoiceIds: expect.arrayContaining([first.id, second.id])
      },
      "Late fee not charged"
    )
  })

  test("logs nothing when an invoice in another currency is inside its grace period", async () => {
    await makeSettings({
      lateFeeEnabled: true,
      lateFeeType: "fixed",
      lateFeeAmountCents: 4_000,
      lateFeeGraceDays: 30
    })

    const invoice = await makeOverdueInvoice({ currency: "USD" })

    const sweep = await getOverdueSweep()

    await sweep()

    expect(await readInvoice(invoice.id)).toMatchObject({ lateFeeCents: null })
    expect(mocks.loggerWarn).not.toHaveBeenCalled()
  })

  test("skips an invoice whose total would be too large and still charges the others", async () => {
    await enableFixedPolicy()

    const tooLarge = await makeOverdueInvoice({ totalCents: 9_007_199_254_736_992 })
    const largest = await makeOverdueInvoice({ totalCents: 9_007_199_254_736_991 })
    const invoice = await makeOverdueInvoice()

    const sweep = await getOverdueSweep()

    await sweep()

    await expectSkipped(tooLarge.id, "total_too_large", 9_007_199_254_736_992)
    expect(await readInvoice(largest.id)).toMatchObject({
      lateFeeCents: 4_000,
      totalCents: 9_007_199_254_740_991
    })
    expect(await readInvoice(invoice.id)).toMatchObject({
      lateFeeCents: 4_000,
      totalCents: 104_000
    })
  })

  test("skips an invoice whose total became too large while the sweep was running", async () => {
    await enableFixedPolicy()

    const pair = [await makeOverdueInvoice(), await makeOverdueInvoice()]

    // The first job queued is the render of the first invoice charged: the sweep has read both
    // invoices by then and has not charged the other.
    mocks.enqueueJob.mockImplementationOnce(
      async (_job: string, payload: { invoiceId: string }) => {
        await database
          .update(invoices)
          .set({ totalCents: 9_007_199_254_740_991 })
          .where(ne(invoices.id, payload.invoiceId))
      }
    )

    const sweep = await getOverdueSweep()

    await sweep()

    const rows = await Promise.all(pair.map(async ({ id }) => await readInvoice(id)))

    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ lateFeeCents: 4_000, totalCents: 104_000 }),
        expect.objectContaining({ lateFeeCents: null, totalCents: 9_007_199_254_740_991 })
      ])
    )
  })

  // 600.00 of 1,000.00 is settled, so 5 % of the 400.00 that is left is 20.00 and not 50.00.
  test.each([
    {
      event: "a payment",
      settle: async (transaction: Writer, invoiceId: string) => {
        await transaction
          .update(invoices)
          .set({ amountPaidCents: 60_000 })
          .where(eq(invoices.id, invoiceId))
      }
    },
    {
      event: "a credit note",
      settle: async (transaction: Writer, invoiceId: string) => {
        await transaction
          .insert(creditNotes)
          .values({ invoiceId, number: "CN-1", currency: "EUR", totalCents: 60_000 })
      }
    }
  ])(
    "charges only what is left when $event is being saved as the sweep runs",
    async ({ settle }) => {
      await enablePercentagePolicy()

      const invoice = await makeOverdueInvoice()
      const sweep = await getOverdueSweep()
      const held = await holdTransaction(async (transaction) => {
        await settle(transaction, invoice.id)
      })
      const running = sweep()

      try {
        await waitForBlockedConnections(1)
      } finally {
        await held.commit()
      }

      await running

      expect(await readInvoice(invoice.id)).toMatchObject({
        lateFeeCents: 2_000,
        totalCents: 102_000
      })
    }
  )

  test("reports an invoice with an amount it cannot read and still charges the others", async () => {
    await enablePercentagePolicy()

    const badTotal = await makeOverdueInvoice()
    const badCredit = await makeOverdueInvoice()
    const creditNote = await makeCreditNote({ invoiceId: badCredit.id })
    const invoice = await makeOverdueInvoice()

    await storeUnreadableAmount(invoices.totalCents, badTotal.id)
    await storeUnreadableAmount(creditNotes.totalCents, creditNote.id)

    const sweep = await getOverdueSweep()

    await sweep()

    const uncharged = await database
      .select({ id: invoices.id })
      .from(invoices)
      .where(isNull(invoices.lateFeeCents))

    expect(await readInvoice(invoice.id)).toMatchObject({ lateFeeCents: 5_000 })
    expect(uncharged.map(({ id }) => id).sort()).toEqual([badTotal.id, badCredit.id].sort())
    expect(mocks.loggerError).toHaveBeenCalledTimes(2)

    for (const invoiceId of [badTotal.id, badCredit.id]) {
      expect(mocks.loggerError).toHaveBeenCalledWith(
        { action: "applyLateFees", invoiceId, err: expect.any(StoredAmountError) },
        "Late fee not charged"
      )
    }
  })
})
