import { eq } from "drizzle-orm"

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, settings } from "@/database/schema"

import { makeSettings, makeUser } from "@/tests/factories"
import { database } from "@/tests/integration/database"
import { toStoredAmount } from "@/tests/support/storedAmount"

const mocks = vi.hoisted(() => ({
  auditInsertFailure: vi.fn(),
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
  getCurrentRole: mocks.getCurrentRole
}))

vi.mock("@/lib/audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/audit")>("@/lib/audit")

  return {
    ...actual,
    writeAuditEntry: async (...args: Parameters<typeof actual.writeAuditEntry>) => {
      mocks.auditInsertFailure()

      await actual.writeAuditEntry(...args)
    }
  }
})

vi.mock("@/lib/logger", () => ({
  logger: {
    error: mocks.loggerError,
    fatal: vi.fn(),
    warn: vi.fn()
  }
}))

const ownerId = "00000000-0000-4000-8000-000000000201"
const ownerSessionId = "session-settingsInvoicing-owner"
const ownerEmail = "owner-invoicing@example.com"

const validInvoicingSettings = {
  invoicePrefix: "INV-",
  numberPaddingWidth: 5,
  nextInvoiceNumber: 42,
  paymentTermsDays: 14,
  defaultNotesInvoice: "Thank you for your business.",
  defaultInvoiceFooter: "Payment is due according to the terms above.",
  defaultHourlyRate: "85.00",
  lateFeeEnabled: false,
  lateFeeType: "percentage",
  lateFeePercentage: "",
  lateFeeAmount: "",
  lateFeeGraceDays: 0,
  lateFeeMax: ""
}

const fixedPolicy = {
  ...validInvoicingSettings,
  nextInvoiceNumber: 1,
  lateFeeEnabled: true,
  lateFeeType: "fixed",
  lateFeeAmount: "40"
}

describe("invoicing settings mutations", () => {
  beforeEach(async () => {
    vi.clearAllMocks()

    await makeUser({ id: ownerId, email: ownerEmail })

    mocks.headers.mockResolvedValue(
      new Headers({
        "user-agent": "Vitest",
        "x-forwarded-for": "203.0.113.30, 198.51.100.2"
      })
    )
    mocks.getSession.mockResolvedValue({
      session: { id: ownerSessionId },
      user: { id: ownerId, email: ownerEmail }
    })
    mocks.getCurrentRole.mockResolvedValue("owner")
  })

  afterEach(() => {
    mocks.auditInsertFailure.mockReset()
  })

  test("stores invoice numbering, payment terms, notes, and footer defaults", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    const result = await saveInvoicingSettings(validInvoicingSettings)
    const [settingsRow] = await database.select().from(settings)
    const auditRows = await database.select().from(auditLogs)

    expect(result).toEqual({
      data: {
        settings: validInvoicingSettings
      }
    })
    expect(settingsRow).toEqual(
      expect.objectContaining({
        invoicePrefix: "INV-",
        numberPaddingWidth: 5,
        nextInvoiceNumber: 42,
        paymentTermsDays: 14,
        defaultNotesInvoice: "Thank you for your business.",
        defaultInvoiceFooter: "Payment is due according to the terms above.",
        defaultHourlyRateCents: 8500
      })
    )
    expect(auditRows).toHaveLength(1)
    expect(auditRows[0]?.event).toBe("settings.invoicing.updated")
    expect(auditRows[0]).toMatchObject({
      actorType: "user",
      actorId: ownerId,
      sessionId: ownerSessionId,
      actorRoles: ["owner"]
    })
    expect(auditRows[0]?.metadata).toEqual(
      expect.objectContaining({
        changedFields: [
          "invoicePrefix",
          "numberPaddingWidth",
          "nextInvoiceNumber",
          "paymentTermsDays",
          "defaultNotesInvoice",
          "defaultInvoiceFooter",
          "defaultHourlyRateCents",
          "lateFeeEnabled",
          "lateFeeGraceDays"
        ]
      })
    )
  })

  test("changes nothing when its audit entry cannot be written", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    const settingsRow = await makeSettings()

    mocks.auditInsertFailure.mockImplementation(() => {
      throw new Error("audit insert refused")
    })

    const result = await saveInvoicingSettings(validInvoicingSettings)

    expect(result).toEqual({ error: "Failed to update invoicing settings" })
    expect(await database.select().from(settings)).toEqual([settingsRow])
  })

  test("normalizes blank invoice notes and footer values to null in storage", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    await database.insert(settings).values({
      invoicePrefix: "INV-",
      numberPaddingWidth: 4,
      nextInvoiceNumber: 10,
      paymentTermsDays: 30,
      defaultNotesInvoice: "Existing notes",
      defaultInvoiceFooter: "Existing footer"
    })

    const result = await saveInvoicingSettings({
      ...validInvoicingSettings,
      numberPaddingWidth: 4,
      nextInvoiceNumber: 10,
      paymentTermsDays: 30,
      defaultNotesInvoice: "   ",
      defaultInvoiceFooter: ""
    })
    const [settingsRow] = await database.select().from(settings)

    expect(result).toEqual({
      data: {
        settings: expect.objectContaining({
          defaultNotesInvoice: "",
          defaultInvoiceFooter: ""
        })
      }
    })
    expect(settingsRow?.defaultNotesInvoice).toBeNull()
    expect(settingsRow?.defaultInvoiceFooter).toBeNull()
  })

  test("refuses to move the next invoice number backwards", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    await database.insert(settings).values({
      nextInvoiceNumber: 25
    })

    const result = await saveInvoicingSettings({
      ...validInvoicingSettings,
      nextInvoiceNumber: 24
    })
    const settingsRow = await database.query.settings.findFirst({
      columns: { nextInvoiceNumber: true }
    })
    const auditRows = await database.select().from(auditLogs)

    expect(result).toEqual({
      error: "Next invoice number cannot be lower than the current next number (25)."
    })
    expect(settingsRow?.nextInvoiceNumber).toBe(25)
    expect(auditRows).toHaveLength(0)
  })

  test("stores a blank default hourly rate as no configured rate", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    await saveInvoicingSettings({ ...validInvoicingSettings, defaultHourlyRate: "" })
    const [settingsRow] = await database.select().from(settings)

    expect(settingsRow?.defaultHourlyRateCents).toBeNull()
  })

  test.each([
    { currency: "JPY", typed: "500" },
    { currency: "KWD", typed: "1.250" }
  ])(
    "reads the amounts in $currency, the default currency, when the form claims EUR",
    async ({ currency, typed }) => {
      const { saveInvoicingSettings } = await import("../mutations")
      const { getInvoicingSettings } = await import("../queries")

      await makeSettings({ defaultCurrency: currency })

      const amounts = { defaultHourlyRate: typed, lateFeeAmount: typed, lateFeeMax: typed }
      const claimed = { currency: "EUR", defaultCurrency: "EUR" }

      const result = await saveInvoicingSettings({ ...fixedPolicy, ...amounts, ...claimed })
      const [settingsRow] = await database.select().from(settings)

      expect(result).toEqual({ data: { settings: expect.objectContaining(amounts) } })
      expect(await getInvoicingSettings()).toMatchObject(amounts)
      expect(settingsRow).toMatchObject({
        defaultCurrency: currency,
        defaultHourlyRateCents: toStoredAmount(typed, currency),
        lateFeeAmountCents: toStoredAmount(typed, currency),
        lateFeeMaxCents: toStoredAmount(typed, currency)
      })
    }
  )

  // A rate, a fee or a cap read as none would change what the instance charges without a word.
  test.each(
    [
      { currency: "EUR", amount: "12.345", message: "Amounts in EUR can have at most 2 decimals" },
      { currency: "JPY", amount: "12.34", message: "Amounts in JPY cannot have decimals" },
      { currency: "EUR", amount: "90071992547409.92", message: "This amount is too large" }
    ].flatMap((refused) => [
      { ...refused, field: "defaultHourlyRate" },
      { ...refused, field: "lateFeeAmount" },
      { ...refused, field: "lateFeeMax" }
    ])
  )(
    "keeps the settings as they were when $field is saved as $amount $currency",
    async ({ currency, amount, message, field }) => {
      const { saveInvoicingSettings } = await import("../mutations")

      const stored = await makeSettings({
        defaultCurrency: currency,
        defaultHourlyRateCents: 8500,
        lateFeeMaxCents: 4000
      })

      const result = await saveInvoicingSettings({
        ...fixedPolicy,
        defaultHourlyRate: "85",
        defaultCurrency: "KWD",
        [field]: amount
      })

      expect(result).toEqual({ error: message })
      expect(await database.select().from(settings)).toEqual([stored])
      expect(await database.select().from(auditLogs)).toEqual([])
      expect(mocks.loggerError).not.toHaveBeenCalled()
    }
  )

  test("returns forbidden without writing settings when the current user is not the owner", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    mocks.getCurrentRole.mockResolvedValueOnce("assistant")

    const result = await saveInvoicingSettings(validInvoicingSettings)
    const settingsRows = await database
      .select()
      .from(settings)
      .where(eq(settings.nextInvoiceNumber, validInvoicingSettings.nextInvoiceNumber))

    expect(result).toEqual({ error: "You do not have permission to do that" })
    expect(settingsRows).toHaveLength(0)
  })
})

describe("late fee policy", () => {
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

  test("leaves the policy off and unconfigured on a first save", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    await saveInvoicingSettings(validInvoicingSettings)

    const [settingsRow] = await database.select().from(settings)

    expect(settingsRow).toMatchObject({
      lateFeeEnabled: false,
      lateFeeType: null,
      lateFeePercentage: null,
      lateFeeAmountCents: null,
      lateFeeGraceDays: 0,
      lateFeeMaxCents: null
    })
  })

  test("stores a percentage policy with its grace period and cap", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    await saveInvoicingSettings({
      ...validInvoicingSettings,
      lateFeeEnabled: true,
      lateFeeType: "percentage",
      lateFeePercentage: "7.5",
      lateFeeGraceDays: 5,
      lateFeeMax: "40.00"
    })

    const [settingsRow] = await database.select().from(settings)

    expect(settingsRow).toMatchObject({
      lateFeeEnabled: true,
      lateFeeType: "percentage",
      lateFeePercentage: "7.500000",
      lateFeeAmountCents: null,
      lateFeeGraceDays: 5,
      lateFeeMaxCents: 4_000
    })
  })

  test.each([
    { typed: "7.50", shown: "7.5" },
    { typed: "1.234567", shown: "1.234567" }
  ])(
    "shows the percentage $typed as $shown and finds no change when it is saved again",
    async ({ typed, shown }) => {
      const { saveInvoicingSettings } = await import("../mutations")
      const { getInvoicingSettings } = await import("../queries")

      await saveInvoicingSettings({
        ...validInvoicingSettings,
        lateFeeEnabled: true,
        lateFeePercentage: typed
      })

      const form = await getInvoicingSettings()

      await saveInvoicingSettings(form)

      expect(form.lateFeePercentage).toBe(shown)
      expect(await database.select().from(auditLogs)).toHaveLength(1)
    }
  )

  test("stores a flat policy as cents and clears the percentage", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    await saveInvoicingSettings({
      ...validInvoicingSettings,
      lateFeeEnabled: true,
      lateFeeType: "fixed",
      lateFeeAmount: "40.00"
    })

    const [settingsRow] = await database.select().from(settings)

    expect(settingsRow).toMatchObject({
      lateFeeEnabled: true,
      lateFeeType: "fixed",
      lateFeePercentage: null,
      lateFeeAmountCents: 4_000
    })
  })

  test("refuses to enable the policy with no amount configured", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    const result = await saveInvoicingSettings({
      ...validInvoicingSettings,
      lateFeeEnabled: true,
      lateFeePercentage: ""
    })

    expect("error" in result).toBe(true)

    const [settingsRow] = await database.select().from(settings)

    expect(settingsRow).toBeUndefined()
  })

  test("keeps the configured terms when the policy is switched off", async () => {
    const { saveInvoicingSettings } = await import("../mutations")

    await saveInvoicingSettings({
      ...validInvoicingSettings,
      lateFeeEnabled: true,
      lateFeePercentage: "5"
    })

    await saveInvoicingSettings({
      ...validInvoicingSettings,
      lateFeeEnabled: false,
      lateFeePercentage: "5"
    })

    const [settingsRow] = await database.select().from(settings)

    expect(settingsRow).toMatchObject({
      lateFeeEnabled: false,
      lateFeeType: "percentage",
      lateFeePercentage: "5.000000"
    })
  })
})
