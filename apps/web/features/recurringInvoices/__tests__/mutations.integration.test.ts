import { asc, eq } from "drizzle-orm"

import { beforeEach, expect, test, vi } from "vitest"

import { auditLogs, recurringInvoices } from "@/database/schema"

import { makeClient, makeRecurringInvoice, makeTaxRate, makeUser } from "@/tests/factories"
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

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    info: vi.fn(),
    warn: vi.fn()
  }
}))

const userId = "00000000-0000-4000-8000-000000000f01"
const sessionId = "session-recurringInvoices-user"

const TOO_LARGE = "The amounts on this invoice are too large. Lower a quantity or a price"

function makeLineItemInput(overrides?: Record<string, unknown>) {
  return {
    description: "Retainer",
    unit: "",
    quantity: "1",
    unitPrice: "1500.00",
    taxRateId: "",
    discountKind: "none",
    discountPercentage: "",
    discountAmount: "",
    ...overrides
  }
}

function makeScheduleInput(overrides: Record<string, unknown>) {
  return {
    name: "Monthly retainer",
    projectId: "",
    templateId: "",
    cadence: "monthly",
    cadenceDay: "5",
    nextRunAt: "2026-09-05",
    endCondition: "never",
    endAfterCount: "",
    endByDate: "",
    autoSend: false,
    currency: "EUR",
    includedHours: "",
    overageRate: "",
    notes: "",
    lineItems: [makeLineItemInput()],
    ...overrides
  }
}

beforeEach(async () => {
  vi.clearAllMocks()

  await makeUser({ id: userId, email: "owner-recurring@example.com" })

  mocks.headers.mockResolvedValue(
    new Headers({ "user-agent": "Vitest", "x-forwarded-for": "203.0.113.50" })
  )
  mocks.getSession.mockResolvedValue({ session: { id: sessionId }, user: { id: userId } })
  mocks.getCurrentRole.mockResolvedValue("owner")
})

test("audits a schedule's pause and deletion as the signed-in user and their session", async () => {
  const { pauseRecurringInvoice, softDeleteRecurringInvoice } = await import("../mutations")

  const schedule = await makeRecurringInvoice({ status: "active" })

  await pauseRecurringInvoice({ id: schedule.id })
  await softDeleteRecurringInvoice({ id: schedule.id })

  const entries = await database.select().from(auditLogs).orderBy(asc(auditLogs.seq))
  const principal = {
    actorType: "user",
    actorId: userId,
    sessionId,
    actorRoles: ["owner"],
    authMethod: null,
    targetEntityType: "recurring_invoice",
    targetEntityId: schedule.id,
    ipAddress: "203.0.113.50"
  }

  expect(entries).toEqual([
    expect.objectContaining({
      event: "recurring_invoice.paused",
      ...principal,
      metadata: { clientId: schedule.clientId, from: "active", to: "paused" }
    }),
    expect.objectContaining({ event: "recurring_invoice.deleted", ...principal })
  ])
})

test("records the role the schedule was paused under", async () => {
  const { pauseRecurringInvoice } = await import("../mutations")

  mocks.getCurrentRole.mockResolvedValue("assistant")

  const schedule = await makeRecurringInvoice({ status: "active" })

  await pauseRecurringInvoice({ id: schedule.id })

  const [stored] = await database
    .select()
    .from(recurringInvoices)
    .where(eq(recurringInvoices.id, schedule.id))
  const [entry] = await database.select().from(auditLogs)

  expect(stored?.status).toBe("paused")
  expect(entry).toMatchObject({ actorRoles: ["assistant"], sessionId })
})

test.each([
  ["BGN", "BGN is not available, select another currency"],
  ["XAU", "Select a currency"],
  ["ZZZ", "Select a currency"]
])("refuses a new schedule in %s", async (currency, message) => {
  const { createRecurringInvoice } = await import("../mutations")

  const client = await makeClient()

  const result = await createRecurringInvoice(makeScheduleInput({ clientId: client.id, currency }))

  expect(result).toEqual({ error: message })
  expect(await database.select().from(recurringInvoices)).toEqual([])
})

test("saves a schedule whose currency was withdrawn without changing its currency", async () => {
  const { updateRecurringInvoice } = await import("../mutations")

  const schedule = await makeRecurringInvoice({ currency: "BGN" })

  const result = await updateRecurringInvoice({
    id: schedule.id,
    ...makeScheduleInput({ clientId: schedule.clientId, currency: "BGN", name: "Renamed" })
  })
  const [stored] = await database.select().from(recurringInvoices)

  expect("data" in result).toBe(true)
  expect(stored).toMatchObject({ currency: "BGN", name: "Renamed" })
})

test.each([
  ["EUR", "BGN"],
  ["BGN", "EEK"]
])("refuses to move a schedule from %s to %s", async (held, currency) => {
  const { updateRecurringInvoice } = await import("../mutations")

  const schedule = await makeRecurringInvoice({ currency: held })

  const result = await updateRecurringInvoice({
    id: schedule.id,
    ...makeScheduleInput({ clientId: schedule.clientId, currency })
  })
  const [stored] = await database.select().from(recurringInvoices)

  expect(result).toEqual({ error: `${currency} is not available, select another currency` })
  expect(stored?.currency).toBe(held)
})

test("keeps the decimals of the lines as they were typed", async () => {
  const { createRecurringInvoice } = await import("../mutations")
  const { getRecurringInvoiceDetail } = await import("../queries")

  const client = await makeClient()
  const taxRate = await makeTaxRate({ percentage: "9.975" })

  await createRecurringInvoice(
    makeScheduleInput({
      clientId: client.id,
      lineItems: [
        makeLineItemInput({
          quantity: "12345",
          unitPrice: "0.0042",
          taxRateId: taxRate.id,
          discountKind: "percentage",
          discountPercentage: "7.50"
        }),
        makeLineItemInput({
          quantity: "1.234567",
          unitPrice: "95",
          discountKind: "fixed",
          discountAmount: "5.00"
        })
      ]
    })
  )

  const [stored] = await database.select().from(recurringInvoices)
  const detail = await getRecurringInvoiceDetail({ id: stored?.id })

  const lines = [
    {
      description: "Retainer",
      unit: null,
      quantity: "12345",
      unitPrice: "0.0042",
      taxRateId: taxRate.id,
      taxPercentage: "9.975",
      discountType: "percentage",
      discountPercentage: "7.5",
      discountAmountCents: null
    },
    {
      description: "Retainer",
      unit: null,
      quantity: "1.234567",
      unitPrice: "95",
      taxRateId: null,
      taxPercentage: "0",
      discountType: "fixed",
      discountPercentage: null,
      discountAmountCents: 500
    }
  ]

  expect(stored?.lineItemsBlueprint).toEqual(lines)
  expect(detail?.lineItems).toEqual(lines)
})

test("saves a schedule whose invoice is the largest amount there is", async () => {
  const { createRecurringInvoice } = await import("../mutations")

  const client = await makeClient()

  const result = await createRecurringInvoice(
    makeScheduleInput({
      clientId: client.id,
      lineItems: [makeLineItemInput({ unitPrice: "90071992547409.91" })]
    })
  )

  expect("data" in result).toBe(true)
})

const oversized = [
  {
    part: "a line",
    overrides: {
      lineItems: [makeLineItemInput({ quantity: "2", unitPrice: "45035996273704.96" })]
    }
  },
  {
    part: "the sum of two lines",
    overrides: {
      lineItems: [
        makeLineItemInput({ unitPrice: "90071992547409.91" }),
        makeLineItemInput({ unitPrice: "0.01" })
      ]
    }
  },
  {
    part: "a fixed discount",
    overrides: {
      lineItems: [
        makeLineItemInput({ discountKind: "fixed", discountAmount: "99999999999999999999" })
      ]
    }
  },
  {
    part: "a year of hours beyond the retainer",
    overrides: {
      includedHours: "10",
      overageRate: "10282190930.07",
      lineItems: [makeLineItemInput({ unitPrice: "0" })]
    }
  },
  {
    part: "the overage rate",
    overrides: { includedHours: "10", overageRate: "99999999999999999999" }
  }
]

test.each(oversized)("refuses a new schedule when $part is too large to hold", async (sample) => {
  const { createRecurringInvoice } = await import("../mutations")

  const client = await makeClient()

  const result = await createRecurringInvoice(
    makeScheduleInput({ clientId: client.id, ...sample.overrides })
  )

  expect(result).toEqual({ error: TOO_LARGE })
  expect(await database.select().from(recurringInvoices)).toEqual([])
  expect(await database.select().from(auditLogs)).toEqual([])
  expect(mocks.loggerError).not.toHaveBeenCalled()
})

test.each(oversized)(
  "keeps a schedule as it was when $part is too large to hold",
  async (sample) => {
    const { updateRecurringInvoice } = await import("../mutations")

    await makeRecurringInvoice()

    const [before] = await database.select().from(recurringInvoices)

    const result = await updateRecurringInvoice({
      id: before?.id,
      ...makeScheduleInput({ clientId: before?.clientId, ...sample.overrides })
    })
    const [after] = await database.select().from(recurringInvoices)

    expect(result).toEqual({ error: TOO_LARGE })
    expect(after).toEqual(before)
    expect(await database.select().from(auditLogs)).toEqual([])
    expect(mocks.loggerError).not.toHaveBeenCalled()
  }
)

test.each([
  { currency: "JPY", typed: "500" },
  { currency: "KWD", typed: "1.250" }
])("stores the amounts of a schedule typed as $typed $currency", async ({ currency, typed }) => {
  const { createRecurringInvoice } = await import("../mutations")

  const client = await makeClient()

  await createRecurringInvoice(
    makeScheduleInput({
      clientId: client.id,
      currency,
      includedHours: "10",
      overageRate: typed,
      lineItems: [makeLineItemInput({ discountKind: "fixed", discountAmount: typed })]
    })
  )

  const [stored] = await database.select().from(recurringInvoices)

  expect(stored).toMatchObject({
    overageRateCents: toStoredAmount(typed, currency),
    lineItemsBlueprint: [{ discountAmountCents: toStoredAmount(typed, currency) }]
  })
})

// An overage rate that cannot be stored would otherwise read as none, and hours beyond the retainer
// would never be billed.
const tooManyDecimals = [
  {
    part: "a fixed discount",
    overrides: {
      lineItems: [makeLineItemInput({ discountKind: "fixed", discountAmount: "12.345" })]
    }
  },
  { part: "the overage rate", overrides: { includedHours: "10", overageRate: "12.345" } }
]

test.each(tooManyDecimals)(
  "refuses $part with more decimals than its currency",
  async ({ overrides }) => {
    const { createRecurringInvoice, updateRecurringInvoice } = await import("../mutations")

    const schedule = await makeRecurringInvoice()
    const before = await database.select().from(recurringInvoices)
    const input = makeScheduleInput({ clientId: schedule.clientId, ...overrides })

    const created = await createRecurringInvoice(input)
    const updated = await updateRecurringInvoice({ id: schedule.id, ...input })

    expect(created).toEqual({ error: "Amounts in EUR can have at most 2 decimals" })
    expect(updated).toEqual({ error: "Amounts in EUR can have at most 2 decimals" })
    expect(await database.select().from(recurringInvoices)).toEqual(before)
    expect(await database.select().from(auditLogs)).toEqual([])
  }
)

// Its price is zero, so no amount is too large and only the quantity can be at fault.
test("refuses a quantity an invoice cannot hold with a message about it", async () => {
  const { createRecurringInvoice } = await import("../mutations")

  const client = await makeClient()

  const result = await createRecurringInvoice(
    makeScheduleInput({
      clientId: client.id,
      lineItems: [makeLineItemInput({ quantity: "100000000000000", unitPrice: "0" })]
    })
  )

  expect(result).toEqual({
    error:
      "Quantity must be a positive number with at most 14 digits before the decimal point and 6 after it"
  })
  expect(await database.select().from(recurringInvoices)).toEqual([])
})
