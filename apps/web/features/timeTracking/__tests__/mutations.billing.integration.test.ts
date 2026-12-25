import { eq, sql } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import {
  auditLogs,
  invoices,
  lineItems,
  projects,
  recurringInvoices,
  settings,
  tasks,
  timeEntries
} from "@/database/schema"

import {
  makeClient,
  makeInvoice,
  makeProject,
  makeRecurringInvoice,
  makeSettings,
  makeTask,
  makeTimeEntry,
  makeUser
} from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { holdTransaction, waitForBlockedConnections } from "@/tests/integration/heldTransactions"

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn(),
  registerJobHandler: vi.fn()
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
  getCurrentRole: mocks.getCurrentRole,
  getSession: mocks.getSession
}))

vi.mock("@/lib/events", () => ({
  emit: mocks.emit
}))

vi.mock("@/lib/jobs", () => ({
  enqueueJob: vi.fn(),
  registerJobHandler: mocks.registerJobHandler
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000b81"
const ownerSessionId = "session-time-billing-owner"
const ownerEmail = "owner-time-billing@example.com"

const ALREADY_INVOICED = "This entry has already been invoiced and can no longer be changed"

type RecurringHandler = (payload: {
  recurringInvoiceId: string
  occurrenceKey: string
}) => Promise<void>

// Kept for the whole file, because the job registers its handler once, when its module loads.
let recurringHandler: RecurringHandler | undefined

async function getRecurringHandler(): Promise<RecurringHandler> {
  await import("@/features/recurringInvoices/jobs")

  recurringHandler ??= mocks.registerJobHandler.mock.calls.find(
    ([name]) => name === "recurring.invoice.generate"
  )?.[1] as RecurringHandler | undefined

  if (!recurringHandler) throw new Error("recurring.invoice.generate handler was not registered")

  return recurringHandler
}

// An hour at 100.00, on a project whose retainer has no hours left at 100.00 an hour beyond it, so
// both ways of billing it raise one line of 100.00.
async function makeBillableEntry() {
  await makeSettings({ nextInvoiceNumber: 1 })

  const client = await makeClient()
  const project = await makeProject({ clientId: client.id, hourlyRateCents: 10_000 })
  const schedule = await makeRecurringInvoice({
    clientId: client.id,
    projectId: project.id,
    nextRunAt: new Date("2026-08-05T00:00:00.000Z"),
    includedHours: 0,
    overageRateCents: 10_000,
    lineItemsBlueprint: [
      {
        description: "Hosting",
        unit: null,
        quantity: "1",
        unitPrice: "0",
        taxRateId: null,
        taxPercentage: "0",
        discountType: null,
        discountPercentage: null,
        discountAmountCents: null
      }
    ]
  })
  const entry = await makeTimeEntry({
    projectId: project.id,
    startedAt: new Date("2026-08-04T09:00:00.000Z"),
    description: "Layout"
  })

  return { entry, schedule }
}

type Billable = Awaited<ReturnType<typeof makeBillableEntry>>

const billings = [
  {
    billing: "a user",
    bill: async ({ entry }: Billable): Promise<unknown> => {
      const { convertBillableWork } = await import("@/features/invoices/billing")

      return convertBillableWork({
        timeEntryIds: [entry.id],
        expenseIds: [],
        grouping: "entry",
        targetInvoiceId: null
      })
    }
  },
  {
    billing: "a recurring schedule",
    bill: async ({ schedule }: Billable): Promise<unknown> => {
      const generate = await getRecurringHandler()

      return generate({ recurringInvoiceId: schedule.id, occurrenceKey: "2026-08-05" })
    }
  }
]

const changes = [
  {
    change: "edit",
    // Two hours instead of one.
    apply: async ({ entry }: Billable, taskId = "") => {
      const { updateTimeEntry } = await import("../mutations")

      return updateTimeEntry({
        id: entry.id,
        projectId: entry.projectId,
        taskId,
        description: "Edited",
        billable: true,
        hourlyRate: "",
        startedAt: "2026-08-04T09:00:00.000Z",
        endedAt: "2026-08-04T11:00:00.000Z"
      })
    }
  },
  {
    change: "delete",
    apply: async ({ entry }: Billable) => {
      const { softDeleteTimeEntry } = await import("../mutations")

      return softDeleteTimeEntry({ id: entry.id })
    }
  }
]

async function readBilledTime() {
  return database
    .select({ quantity: lineItems.quantity, totalCents: lineItems.totalCents })
    .from(lineItems)
    .where(eq(lineItems.unitPrice, "100.0000000000"))
}

describe("changing an entry while it is billed", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  // The table lock stops the billing at the insert of its invoice, once it has priced the entry.
  test.each(billings.flatMap((billing) => changes.map((change) => ({ ...billing, ...change }))))(
    "refuses to $change an entry that $billing bills first",
    async ({ bill, apply }) => {
      const billable = await makeBillableEntry()
      const gate = await holdTransaction((transaction) =>
        transaction.execute(sql`lock table ${invoices} in share mode`)
      )
      const billing = bill(billable)
      let changing: ReturnType<typeof apply> | undefined

      try {
        await waitForBlockedConnections(1)

        changing = apply(billable)

        await waitForBlockedConnections(2)
      } finally {
        await gate.commit()
      }

      await billing

      const [invoice] = await database.select().from(invoices)

      expect(await changing).toEqual({ error: ALREADY_INVOICED })
      expect(await database.select().from(timeEntries)).toEqual([
        { ...billable.entry, invoicedInId: invoice?.id, updatedAt: expect.any(Date) }
      ])
      expect(await readBilledTime()).toEqual([{ quantity: "1.000000", totalCents: 10_000 }])
      expect(
        await database
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.targetEntityId, billable.entry.id))
      ).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  // The table lock stops the edit at its own update, with its other locks taken.
  test.each(billings)("bills the hours of an edit that $billing waits for", async ({ bill }) => {
    const billable = await makeBillableEntry()
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${timeEntries} in share mode`)
    )
    const editing = changes[0]?.apply(billable)
    let billing: Promise<unknown> | undefined

    try {
      await waitForBlockedConnections(1)

      billing = bill(billable)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    await billing

    const [invoice] = await database.select().from(invoices)
    const [entry] = await database.select().from(timeEntries)

    expect(await editing).toEqual({ data: { entry: expect.anything() } })
    expect(entry).toMatchObject({ durationSeconds: 7200, invoicedInId: invoice?.id })
    expect(await readBilledTime()).toEqual([{ quantity: "2.000000", totalCents: 20_000 }])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test.each(billings)(
    "does not bill an entry whose delete $billing waits for",
    async ({ bill }) => {
      const billable = await makeBillableEntry()
      const deletedAt = new Date("2026-08-05T09:00:00.000Z")
      const deletion = await holdTransaction((transaction) =>
        transaction
          .update(timeEntries)
          .set({ deletedAt })
          .where(eq(timeEntries.id, billable.entry.id))
      )
      const billing = bill(billable)

      try {
        await waitForBlockedConnections(1)
      } finally {
        await deletion.commit()
      }

      await billing

      const [entry] = await database.select().from(timeEntries)

      expect(entry).toMatchObject({ deletedAt, invoicedInId: null })
      expect(await readBilledTime()).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  // The edit reads its task after the settings, the client and the project, and before the entry, so
  // the table lock stops it where a schedule that had only the entry would make both wait forever.
  test("bills the hours of an edit that has not reached the entry yet", async () => {
    const billable = await makeBillableEntry()
    const task = await makeTask({ projectId: billable.entry.projectId })
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${tasks} in access exclusive mode`)
    )
    const editing = changes[0]?.apply(billable, task.id)
    let billing: Promise<unknown> | undefined

    try {
      await waitForBlockedConnections(1)

      billing = billings[1]?.bill(billable)

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    await billing

    expect(await editing).toEqual({ data: { entry: expect.anything() } })
    expect(await readBilledTime()).toEqual([{ quantity: "2.000000", totalCents: 20_000 }])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  // Holding the settings stops the billing between its plan, for the first client, and its locks.
  test("bills nothing when the project moves to another client first", async () => {
    const billable = await makeBillableEntry()
    const other = await makeClient()
    const gate = await holdTransaction((transaction) =>
      transaction.select().from(settings).for("update")
    )
    const billing = billings[0]?.bill(billable)

    try {
      await waitForBlockedConnections(1)

      await database.delete(recurringInvoices).where(eq(recurringInvoices.id, billable.schedule.id))
      await database
        .update(projects)
        .set({ clientId: other.id })
        .where(eq(projects.id, billable.entry.projectId))
    } finally {
      await gate.commit()
    }

    expect(await billing).toEqual({
      error: "The selection has just moved to another client. Try again"
    })
    expect(await database.select().from(invoices)).toEqual([])
    expect(await database.select().from(timeEntries)).toEqual([billable.entry])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  })

  test("adds the hours of an edit that it waits for to a draft", async () => {
    const { convertBillableWork } = await import("@/features/invoices/billing")
    const { entry } = await makeBillableEntry()
    const draft = await makeInvoice({
      projectId: entry.projectId,
      currency: "EUR",
      status: "draft"
    })
    const edit = await holdTransaction((transaction) =>
      transaction
        .update(timeEntries)
        .set({ durationSeconds: 7200 })
        .where(eq(timeEntries.id, entry.id))
    )
    const billing = convertBillableWork({
      timeEntryIds: [entry.id],
      expenseIds: [],
      grouping: "entry",
      targetInvoiceId: draft.id
    })

    try {
      await waitForBlockedConnections(1)
    } finally {
      await edit.commit()
    }

    expect("data" in (await billing)).toBe(true)
    expect(await readBilledTime()).toEqual([{ quantity: "2.000000", totalCents: 20_000 }])
  })

  test("says that an entry deleted while its edit waits is not there", async () => {
    const billable = await makeBillableEntry()
    const deletion = await holdTransaction((transaction) =>
      transaction
        .update(timeEntries)
        .set({ deletedAt: new Date("2026-08-05T09:00:00.000Z") })
        .where(eq(timeEntries.id, billable.entry.id))
    )
    const editing = changes[0]?.apply(billable)

    try {
      await waitForBlockedConnections(1)
    } finally {
      await deletion.commit()
    }

    expect(await editing).toEqual({ error: "Time entry not found" })
  })

  test("leaves a timer that is still running for the next invoice of a schedule", async () => {
    const billable = await makeBillableEntry()
    const running = await makeTimeEntry({
      projectId: billable.entry.projectId,
      userId: ownerId,
      endedAt: null,
      durationSeconds: null
    })

    await billings[1]?.bill(billable)

    const [stored] = await database.select().from(timeEntries).where(eq(timeEntries.id, running.id))

    expect(stored).toEqual(running)
    expect(await readBilledTime()).toEqual([{ quantity: "1.000000", totalCents: 10_000 }])
  })
})
