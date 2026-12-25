import { eq, isNull } from "drizzle-orm"

import { isSelectableCurrency } from "@remit/core"

import { t } from "@/lib/i18n/server"

import { toSessionAuditEntry, type SessionAuditContext } from "@/lib/auth/auditContext"

import { writeAuditEntry } from "@/lib/audit"

import { emit } from "@/lib/events"

import { database } from "@/database"
import { clients, settings } from "@/database/schema"

import {
  planDefaultCurrencyChange,
  type ClientRateMove,
  type DefaultAmounts,
  type InconvertibleDefault
} from "./services"

type SettingsTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

type SettingsValues = typeof settings.$inferInsert & { defaultCurrency: string }

type LockedSettings = DefaultAmounts & { id: string; defaultCurrency: string }

type SettingsWrite = { data: { clientRates: ClientRateMove[] } } | { error: string }

const CLIENT_RATE_FIELDS = ["defaultHourlyRateCents"]

// The one write that stores the default currency, together with what else its form holds. The
// caller has checked that the user is the owner.
//
// It is here and not in the settings feature, which needs it as well, because the settings pages
// reach this feature through the sign-in screens, so an import of settings from here would close an
// import cycle.
export async function saveSettingsWithCurrency(
  context: SessionAuditContext,
  values: SettingsValues
): Promise<{ data: { success: true } } | { error: string }> {
  const written = await database.transaction((transaction) =>
    writeSettings(transaction, context, values)
  )

  if ("error" in written) return written

  for (const { id } of written.data.clientRates) {
    await emit("client.updated", {
      clientId: id,
      userId: context.userId,
      changedFields: CLIENT_RATE_FIELDS
    })
  }

  return { data: { success: true } }
}

async function writeSettings(
  transaction: SettingsTransaction,
  context: SessionAuditContext,
  values: SettingsValues
): Promise<SettingsWrite> {
  // The first lock of the order that `database/projectLock.ts` states. It waits for every write
  // that has read the default currency or an amount in it, except the late-fee sweep
  // (`features/invoices/lateFees.ts`), which takes no lock: one statement reads the fee together
  // with its currency, and a fee with an amount in it is charged only on invoices in that currency.
  const [existing] = await transaction
    .select({
      id: settings.id,
      defaultCurrency: settings.defaultCurrency,
      defaultHourlyRateCents: settings.defaultHourlyRateCents,
      lateFeeAmountCents: settings.lateFeeAmountCents,
      lateFeeMaxCents: settings.lateFeeMaxCents
    })
    .from(settings)
    .limit(1)
    .for("no key update")

  const { defaultCurrency } = values

  if (existing?.defaultCurrency !== defaultCurrency && !isSelectableCurrency(defaultCurrency)) {
    return { error: t("errors.currencyUnavailable", { currency: defaultCurrency }) }
  }

  if (!existing) {
    await transaction.insert(settings).values(values)

    return { data: { clientRates: [] } }
  }

  if (existing.defaultCurrency !== defaultCurrency) {
    return changeDefaultCurrency(transaction, context, existing, values)
  }

  await transaction.update(settings).set(values).where(eq(settings.id, existing.id))

  return { data: { clientRates: [] } }
}

// Rescales every amount that is in the default currency without naming it: those of the settings,
// and the rate of each client with no currency of its own. Clients in the trash count, because they
// can be restored. A project names its currency, so none changes.
async function changeDefaultCurrency(
  transaction: SettingsTransaction,
  context: SessionAuditContext,
  existing: LockedSettings,
  values: SettingsValues
): Promise<SettingsWrite> {
  const conversion = { from: existing.defaultCurrency, to: values.defaultCurrency }

  const followingClients = await transaction
    .select({
      id: clients.id,
      name: clients.name,
      defaultHourlyRateCents: clients.defaultHourlyRateCents,
      deletedAt: clients.deletedAt
    })
    .from(clients)
    .where(isNull(clients.currency))
    .orderBy(clients.id)
    .for("no key update")

  const plan = planDefaultCurrencyChange(existing, followingClients, conversion)

  if (plan.outcome === "inconvertible") {
    return { error: toRefusalMessage(plan.amount, conversion.to) }
  }

  await transaction
    .update(settings)
    .set({ ...values, ...plan.amounts })
    .where(eq(settings.id, existing.id))

  await writeAuditEntry(transaction, "settings.defaultCurrency.changed", {
    ...toSessionAuditEntry(context, { type: "settings", id: existing.id }),
    metadata: {
      ...conversion,
      changedFields: plan.changedFields,
      clientRateCount: followingClients.filter((client) => client.defaultHourlyRateCents !== null)
        .length
    }
  })

  for (const { id, defaultHourlyRateCents } of plan.clientRates) {
    await transaction.update(clients).set({ defaultHourlyRateCents }).where(eq(clients.id, id))

    await writeAuditEntry(transaction, "client.updated", {
      ...toSessionAuditEntry(context, { type: "client", id }),
      metadata: { changedFields: CLIENT_RATE_FIELDS }
    })
  }

  return { data: { clientRates: plan.clientRates } }
}

function toRefusalMessage(amount: InconvertibleDefault, currency: string): string {
  switch (amount.kind) {
    case "defaultHourlyRateCents":
      return t("settings.business.errors.hourlyRateInconvertible", { currency })
    case "lateFeeAmountCents":
      return t("settings.business.errors.lateFeeInconvertible", { currency })
    case "lateFeeMaxCents":
      return t("settings.business.errors.lateFeeMaxInconvertible", { currency })
    case "clientRate":
      return t("settings.business.errors.clientRateInconvertible", {
        client: amount.client,
        currency,
        restore: amount.inTrash ? "client" : "none"
      })
  }
}
