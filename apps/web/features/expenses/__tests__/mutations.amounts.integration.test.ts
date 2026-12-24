import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, expenses, uploads } from "@/database/schema"

import { makeExpense, makeSettings, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  deleteStorageObject: vi.fn(),
  emit: vi.fn(),
  getStorageObjectBytes: vi.fn(),
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn(),
  revalidatePath: vi.fn()
}))

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath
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

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    warn: vi.fn()
  }
}))

vi.mock("@/lib/storage/s3", () => ({
  deleteStorageObject: mocks.deleteStorageObject,
  getStorageObjectBytes: mocks.getStorageObjectBytes
}))

const ownerId = "00000000-0000-4000-8000-000000000c41"
const ownerEmail = "owner-expense-amounts@example.com"

const receipt = {
  objectKey: "expenses/00000000-0000-4000-8000-000000000c02.pdf",
  filename: "ticket.pdf",
  mimeType: "application/pdf",
  sizeBytes: 24_000
}

function expenseInput(overrides?: Record<string, unknown>) {
  return {
    projectId: "",
    clientId: "",
    spentAt: "2026-08-06",
    amount: "120.50",
    currency: "EUR",
    category: "Travel",
    description: "Train to client site",
    rebillable: false,
    markupPercentage: "",
    receipt: null,
    ...overrides
  }
}

describe("the amount of an expense", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    mocks.getStorageObjectBytes.mockResolvedValue(Buffer.from("stored-receipt-bytes"))

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings()

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: "session-expense-amounts-owner" },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  test.each([
    { currency: "JPY", typed: "500" },
    { currency: "KWD", typed: "1.250" }
  ])("stores $typed $currency and shows it again", async ({ currency, typed }) => {
    const { createExpense, updateExpense } = await import("../mutations")

    const created = await createExpense(expenseInput({ currency, amount: typed }))

    if ("error" in created) throw new Error(created.error)

    const { expense: form } = created.data
    const saved = await updateExpense(form)
    const [row] = await database.select().from(expenses)
    const [entry] = await database.select().from(auditLogs)

    expect(form.amount).toBe(typed)
    expect(saved).toEqual({ data: { expense: form } })
    expect(row?.amountCents).toBe(toStoredAmount(typed, currency))
    expect(entry?.metadata).toMatchObject({
      amountCents: toStoredAmount(typed, currency),
      currency
    })
  })

  // Past the range a number skips every other integer, so 90071992547409.93 would be stored as
  // 90071992547409.92 if it were accepted.
  const refusedAmounts = [
    { amount: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
    { amount: "90071992547409.92", message: "This amount is too large" },
    { amount: "90071992547409.93", message: "This amount is too large" }
  ].flatMap((refused) => [
    { ...refused, rebillable: false },
    { ...refused, rebillable: true }
  ])

  test.each(refusedAmounts)(
    "refuses a new expense of $amount when rebillable is $rebillable and stores nothing",
    async ({ amount, message, rebillable }) => {
      const { createExpense } = await import("../mutations")

      const result = await createExpense(expenseInput({ amount, rebillable, receipt }))

      expect(result).toEqual({ error: message })
      expect(await database.select().from(expenses)).toEqual([])
      expect(await database.select().from(uploads)).toEqual([])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.emit).not.toHaveBeenCalled()
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test.each(refusedAmounts)(
    "keeps an expense as it was when it is saved at $amount and rebillable is $rebillable",
    async ({ amount, message, rebillable }) => {
      const { updateExpense } = await import("../mutations")

      const expense = await makeExpense()

      const result = await updateExpense({
        ...expenseInput({ amount, rebillable, receipt }),
        id: expense.id
      })

      expect(result).toEqual({ error: message })
      expect(await database.select().from(expenses)).toEqual([expense])
      expect(await database.select().from(uploads)).toEqual([])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )
})
