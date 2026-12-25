import { sql } from "drizzle-orm"

import { beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, settings } from "@/database/schema"

import { makeSettings, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { holdTransaction, waitForBlockedConnections } from "@/tests/integration/heldTransactions"

const mocks = vi.hoisted(() => ({
  getCurrentRole: vi.fn(),
  getSession: vi.fn(),
  headers: vi.fn(),
  loggerError: vi.fn(),
  revalidatePath: vi.fn()
}))

vi.mock("@remit/core", async (importOriginal) => {
  const { withIsoRescale } = await import("@/tests/support/isoRescale")

  return withIsoRescale(await importOriginal<typeof import("@remit/core")>())
})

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
  getCurrentRole: mocks.getCurrentRole
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000271"
const ownerSessionId = "session-invoicing-concurrency-owner"
const ownerEmail = "owner-invoicing-concurrency@example.com"

async function saveInvoicing(overrides?: Record<string, unknown>) {
  const { saveInvoicingSettings } = await import("../mutations")

  return saveInvoicingSettings({
    invoicePrefix: "INV-",
    numberPaddingWidth: 4,
    nextInvoiceNumber: 42,
    paymentTermsDays: 30,
    defaultNotesInvoice: "",
    defaultInvoiceFooter: "",
    defaultHourlyRate: "",
    lateFeeEnabled: false,
    lateFeeType: "fixed",
    lateFeePercentage: "",
    lateFeeAmount: "",
    lateFeeGraceDays: 0,
    lateFeeMax: "",
    ...overrides
  })
}

async function saveDefaultCurrency(defaultCurrency: string) {
  const { saveRegionalDefaultsSettings } = await import("../../business/mutations")

  return saveRegionalDefaultsSettings({
    defaultCurrency,
    defaultLocale: "en",
    defaultTimezone: "UTC"
  })
}

describe("invoicing settings saved while they change", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })
    await makeSettings({ defaultCurrency: "EUR", nextInvoiceNumber: 42 })

    mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Vitest" }))
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  test("reads the amounts in the default currency that was saved first", async () => {
    const change = await holdTransaction((transaction) =>
      transaction.update(settings).set({ defaultCurrency: "JPY" })
    )
    const saving = saveInvoicing({ defaultHourlyRate: "85.00" })

    try {
      await waitForBlockedConnections(1)
    } finally {
      await change.commit()
    }

    expect(await saving).toEqual({ error: "Amounts in JPY cannot have decimals" })
    expect(await database.select().from(settings)).toMatchObject([
      { defaultCurrency: "JPY", defaultHourlyRateCents: null }
    ])
    expect(await database.select().from(auditLogs)).toEqual([])
  })

  // The table lock stops the save at its audit entry, once the settings are written.
  test("has its amounts changed by a default currency that was saved second", async () => {
    const gate = await holdTransaction((transaction) =>
      transaction.execute(sql`lock table ${auditLogs} in share mode`)
    )
    const saving = saveInvoicing({
      defaultHourlyRate: "85.00",
      lateFeeAmount: "40.00",
      lateFeeMax: "25.00"
    })
    let changing: ReturnType<typeof saveDefaultCurrency> | undefined

    try {
      await waitForBlockedConnections(1)

      changing = saveDefaultCurrency("JPY")

      await waitForBlockedConnections(2)
    } finally {
      await gate.commit()
    }

    expect("data" in (await saving)).toBe(true)
    expect("data" in ((await changing) ?? {})).toBe(true)
    expect(await database.select().from(settings)).toMatchObject([
      {
        defaultCurrency: "JPY",
        defaultHourlyRateCents: 85,
        lateFeeAmountCents: 40,
        lateFeeMaxCents: 25
      }
    ])
  })

  test("does not take back an invoice number that was claimed first", async () => {
    const claim = await holdTransaction((transaction) =>
      transaction.update(settings).set({ nextInvoiceNumber: 43 })
    )
    const saving = saveInvoicing({ nextInvoiceNumber: 42, paymentTermsDays: 14 })

    try {
      await waitForBlockedConnections(1)
    } finally {
      await claim.commit()
    }

    expect(await saving).toEqual({
      error: "Next invoice number cannot be lower than the current next number (43)."
    })
    expect(await database.select().from(settings)).toMatchObject([{ nextInvoiceNumber: 43 }])
  })
})
