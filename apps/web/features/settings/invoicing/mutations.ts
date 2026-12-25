"use server"

import { revalidatePath } from "next/cache"

import { headers } from "next/headers"

import { eq } from "drizzle-orm"

import { normalizeDecimal } from "@remit/core"

import { t } from "@/lib/i18n/server"

import { auth } from "@/lib/auth"
import { toSessionAuditEntry } from "@/lib/auth/auditContext"
import { getCurrentRole, type Role } from "@/lib/auth/session"

import { writeAuditEntry } from "@/lib/audit"

import { logger } from "@/lib/logger"

import { convertTypedAmount, getIpAddress, RefusedAmountError } from "@/lib/utils"

import { database } from "@/database"
import { settings } from "@/database/schema"

import { toInvoicingSettingsFormData } from "./queries"
import { invoicingSettingsSchema, type InvoicingSettingsValues } from "./schemas"

type SaveInvoicingSettingsResult =
  { data: { settings: InvoicingSettingsValues } } | { error: string }

type InvoicingSettingsWriteContext = {
  userId: string
  sessionId: string
  role: Role
  ipAddress: string | null
  userAgent: string | null
}

type InvoicingSettingsWriteGate = { context: InvoicingSettingsWriteContext } | { error: string }

type InvoicingSettingsTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

type PersistedInvoicingSettings = {
  id: string
  defaultCurrency: string
  invoicePrefix: string
  numberPaddingWidth: number
  nextInvoiceNumber: number
  paymentTermsDays: number
  defaultNotesInvoice: string | null
  defaultInvoiceFooter: string | null
  defaultHourlyRateCents: number | null
  lateFeeEnabled: boolean
  lateFeeType: "percentage" | "fixed" | null
  lateFeePercentage: string | null
  lateFeeAmountCents: number | null
  lateFeeGraceDays: number
  lateFeeMaxCents: number | null
}

type InvoicingSettingsWritePlan = {
  values: Partial<typeof settings.$inferInsert>
  changedFields: string[]
}

const invoicingSettingsColumns = {
  id: settings.id,
  defaultCurrency: settings.defaultCurrency,
  invoicePrefix: settings.invoicePrefix,
  numberPaddingWidth: settings.numberPaddingWidth,
  nextInvoiceNumber: settings.nextInvoiceNumber,
  paymentTermsDays: settings.paymentTermsDays,
  defaultNotesInvoice: settings.defaultNotesInvoice,
  defaultInvoiceFooter: settings.defaultInvoiceFooter,
  defaultHourlyRateCents: settings.defaultHourlyRateCents,
  lateFeeEnabled: settings.lateFeeEnabled,
  lateFeeType: settings.lateFeeType,
  lateFeePercentage: settings.lateFeePercentage,
  lateFeeAmountCents: settings.lateFeeAmountCents,
  lateFeeGraceDays: settings.lateFeeGraceDays,
  lateFeeMaxCents: settings.lateFeeMaxCents
} as const

export async function saveInvoicingSettings(input: unknown): Promise<SaveInvoicingSettingsResult> {
  const gate = await requireInvoicingSettingsWrite()

  if ("error" in gate) return gate

  const parsed = invoicingSettingsSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const savedSettings = await database.transaction(async (transaction) => {
      const existing = await lockInvoicingSettings(transaction)

      // The forward-only rule is checked twice on purpose, and this is the half that counts. The
      // schema's floor (`createInvoicingSettingsSchema`) is built from whatever the counter read at
      // page render, so it only turns a stale form into a field error; by the time the write lands
      // an invoice may have consumed a number since. Only this comparison sees the current row.
      if (existing && parsed.data.nextInvoiceNumber < existing.nextInvoiceNumber) {
        throw new ExpectedInvoicingSettingsError(
          t("settings.invoicing.validation.nextInvoiceNumberForward", {
            number: existing.nextInvoiceNumber
          })
        )
      }

      const writePlan = buildInvoicingSettingsWritePlan(parsed.data, existing)
      const saved = await upsertInvoicingSettings(transaction, writePlan, existing)

      if (writePlan.changedFields.length > 0) {
        await writeInvoicingSettingsAudit(transaction, context, saved.id, writePlan)
      }

      return saved
    })

    revalidatePath("/settings/invoicing")

    return { data: { settings: toInvoicingSettingsFormData(savedSettings) } }
  } catch (error) {
    return handleInvoicingSettingsError(error, "saveInvoicingSettings", context.userId)
  }
}

async function requireInvoicingSettingsWrite(): Promise<InvoicingSettingsWriteGate> {
  const requestHeaders = await headers()
  const session = await auth.api.getSession({ headers: requestHeaders })

  if (!session) return { error: t("errors.unauthorized") }

  const role = await getCurrentRole({ headers: requestHeaders, userId: session.user.id })

  if (role !== "owner") return { error: t("errors.forbidden") }

  return {
    context: {
      userId: session.user.id,
      sessionId: session.session.id,
      role,
      ipAddress: getIpAddress(requestHeaders),
      userAgent: requestHeaders.get("user-agent")
    }
  }
}

// Held until the save commits, so that the default currency the amounts are read in and the next
// invoice number are still those of the row when it is written. It is the only row this save locks
// (`database/projectLock.ts` states the order for a transaction that locks more).
async function lockInvoicingSettings(
  transaction: InvoicingSettingsTransaction
): Promise<PersistedInvoicingSettings | null> {
  const [existing] = await transaction
    .select(invoicingSettingsColumns)
    .from(settings)
    .limit(1)
    .for("no key update")

  return existing ?? null
}

function buildInvoicingSettingsWritePlan(
  values: InvoicingSettingsValues,
  existing: PersistedInvoicingSettings | null
): InvoicingSettingsWritePlan {
  const defaultNotesInvoice = emptyToNull(values.defaultNotesInvoice)
  const defaultInvoiceFooter = emptyToNull(values.defaultInvoiceFooter)
  const invoicePrefix = values.invoicePrefix.trim()
  const currency = existing?.defaultCurrency ?? "EUR"
  const defaultHourlyRateCents = convertTypedAmount(emptyToNull(values.defaultHourlyRate), currency)
  const lateFee = toLateFeeColumns(values, currency)
  const writeValues: Partial<typeof settings.$inferInsert> = {
    invoicePrefix,
    numberPaddingWidth: values.numberPaddingWidth,
    nextInvoiceNumber: values.nextInvoiceNumber,
    paymentTermsDays: values.paymentTermsDays,
    defaultNotesInvoice,
    defaultInvoiceFooter,
    defaultHourlyRateCents,
    ...lateFee
  }
  const changedFields = getChangedFields([
    ["invoicePrefix", existing?.invoicePrefix ?? null, invoicePrefix],
    ["numberPaddingWidth", existing?.numberPaddingWidth ?? null, values.numberPaddingWidth],
    ["nextInvoiceNumber", existing?.nextInvoiceNumber ?? null, values.nextInvoiceNumber],
    ["paymentTermsDays", existing?.paymentTermsDays ?? null, values.paymentTermsDays],
    ["defaultNotesInvoice", existing?.defaultNotesInvoice ?? null, defaultNotesInvoice],
    ["defaultInvoiceFooter", existing?.defaultInvoiceFooter ?? null, defaultInvoiceFooter],
    ["defaultHourlyRateCents", existing?.defaultHourlyRateCents ?? null, defaultHourlyRateCents],
    [
      "lateFeeEnabled",
      toComparable(existing?.lateFeeEnabled ?? null),
      toComparable(lateFee.lateFeeEnabled)
    ],
    ["lateFeeType", existing?.lateFeeType ?? null, lateFee.lateFeeType],
    // `numeric` round-trips padded, so "5" written and "5.000000" read back are the same percentage
    // and must not register as a change on every save.
    [
      "lateFeePercentage",
      normalizeDecimal(existing?.lateFeePercentage ?? null),
      normalizeDecimal(lateFee.lateFeePercentage)
    ],
    ["lateFeeAmountCents", existing?.lateFeeAmountCents ?? null, lateFee.lateFeeAmountCents],
    ["lateFeeGraceDays", existing?.lateFeeGraceDays ?? null, lateFee.lateFeeGraceDays],
    ["lateFeeMaxCents", existing?.lateFeeMaxCents ?? null, lateFee.lateFeeMaxCents]
  ])

  return {
    values: writeValues,
    changedFields
  }
}

type LateFeeColumns = {
  lateFeeEnabled: boolean
  lateFeeType: "percentage" | "fixed" | null
  lateFeePercentage: string | null
  lateFeeAmountCents: number | null
  lateFeeGraceDays: number
  lateFeeMaxCents: number | null
}

// The type is written only when the amount beside it is filled, which is what
// `chk_settings_late_fee_shape` demands, and it survives the switch being turned off: an operator
// who disables the policy for a month should find their terms still there when they turn it back on.
function toLateFeeColumns(values: InvoicingSettingsValues, currency: string): LateFeeColumns {
  const graceAndCap = {
    lateFeeEnabled: values.lateFeeEnabled,
    lateFeeGraceDays: values.lateFeeGraceDays,
    lateFeeMaxCents: convertTypedAmount(emptyToNull(values.lateFeeMax), currency)
  }

  if (values.lateFeeType === "percentage" && values.lateFeePercentage !== "") {
    return {
      ...graceAndCap,
      lateFeeType: "percentage",
      lateFeePercentage: values.lateFeePercentage,
      lateFeeAmountCents: null
    }
  }

  if (values.lateFeeType === "fixed" && values.lateFeeAmount !== "") {
    return {
      ...graceAndCap,
      lateFeeType: "fixed",
      lateFeePercentage: null,
      lateFeeAmountCents: convertTypedAmount(values.lateFeeAmount, currency)
    }
  }

  return { ...graceAndCap, lateFeeType: null, lateFeePercentage: null, lateFeeAmountCents: null }
}

// `getChangedFields` compares strings and numbers, so the one boolean column is folded to that
// shape here rather than widening its signature for it.
function toComparable(value: boolean | null): string | null {
  return value === null ? null : String(value)
}

function getChangedFields(
  comparisons: Array<
    [field: string, previous: string | number | null, next: string | number | null]
  >
): string[] {
  return comparisons.flatMap(([field, previous, next]) => (previous !== next ? [field] : []))
}

async function upsertInvoicingSettings(
  transaction: InvoicingSettingsTransaction,
  writePlan: InvoicingSettingsWritePlan,
  existing: PersistedInvoicingSettings | null
): Promise<PersistedInvoicingSettings> {
  if (existing) {
    if (writePlan.changedFields.length === 0) return existing

    const [updatedSettings] = await transaction
      .update(settings)
      .set(writePlan.values)
      .where(eq(settings.id, existing.id))
      .returning(invoicingSettingsColumns)

    if (!updatedSettings) throw new Error("Invoicing settings update returned no row")

    return updatedSettings
  }

  const [createdSettings] = await transaction
    .insert(settings)
    .values(writePlan.values)
    .returning(invoicingSettingsColumns)

  if (!createdSettings) throw new Error("Invoicing settings insert returned no row")

  return createdSettings
}

async function writeInvoicingSettingsAudit(
  transaction: InvoicingSettingsTransaction,
  context: InvoicingSettingsWriteContext,
  settingsId: string,
  writePlan: InvoicingSettingsWritePlan
): Promise<void> {
  await writeAuditEntry(transaction, "settings.invoicing.updated", {
    ...toSessionAuditEntry(context, { type: "settings", id: settingsId }),
    metadata: {
      changedFields: writePlan.changedFields
    }
  })
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim()

  return trimmed.length > 0 ? trimmed : null
}

function handleInvoicingSettingsError(
  error: unknown,
  action: string,
  userId: string | null
): { error: string } {
  if (error instanceof ExpectedInvoicingSettingsError) return { error: error.message }
  if (error instanceof RefusedAmountError) return { error: error.message }

  logger.error({ action, userId, err: error }, "Invoicing settings action failed")

  return { error: t("settings.invoicing.errors.updateFailed") }
}

class ExpectedInvoicingSettingsError extends Error {}
