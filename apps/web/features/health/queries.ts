import { createHash } from "node:crypto"
import { mkdir, readFile, statfs } from "node:fs/promises"
import path from "node:path"

import { sql } from "drizzle-orm"

import { formatBytes, formatDate } from "@remit/core"

import i18n from "@/lib/i18n/i18n"
import { t } from "@/lib/i18n/server"

import { logger } from "@/lib/logger"

import { env } from "@/lib/config/env"

import { database } from "@/database"

import { isEmailConfigured } from "@/features/email/server"

import pkg from "@/package.json"

import { getStorageHealthCheck } from "./checks/storageHealthCheck"
import {
  classifyPublicUrlProbeFailure,
  evaluateBackupFreshness,
  evaluateDiskUsage,
  evaluateEmailHealth,
  evaluateMigrationDrift,
  evaluatePublicUrl,
  evaluateStripeHealth,
  type PublicUrlProbeFailure
} from "./services/evaluateHealth"
import { getReleaseLinks } from "./services/releaseLinks"
import { type HealthCheckResult, type MigrationDrift, type SystemInfo } from "./types"

type SettingsRow = NonNullable<Awaited<ReturnType<typeof readHealthSettings>>>

type DatabaseConnectivityResult = { ok: true } | { ok: false; reason: string; error: unknown }

const BACKUP_WARNING_AGE_MS = 7 * 24 * 60 * 60 * 1000
const PUBLIC_URL_PROBE_TIMEOUT_MS = 5_000
const DATA_DIR = path.resolve(env.REMIT_DATA_DIR)
const MIGRATIONS_JOURNAL_PATH = path.resolve("drizzle/migrations/meta/_journal.json")

const getHealthLocale = (): string => i18n.resolvedLanguage ?? i18n.language ?? "en"

export async function checkDatabaseConnectivity(): Promise<DatabaseConnectivityResult> {
  try {
    await database.execute(sql`SELECT 1`)

    return { ok: true }
  } catch (error) {
    return { ok: false, reason: "Database unavailable", error }
  }
}

export async function getHealthChecks(): Promise<HealthCheckResult[]> {
  const [databaseCheck, settingsRow] = await Promise.all([
    getDatabaseHealthCheck(),
    getSettingsForHealth()
  ])

  const [storageCheck, diskCheck, migrationsCheck, publicUrlCheck] = await Promise.all([
    getStorageHealthCheck(settingsRow),
    getDiskUsageHealthCheck(),
    getMigrationsHealthCheck(),
    getPublicUrlHealthCheck()
  ])

  return [
    databaseCheck,
    migrationsCheck,
    storageCheck,
    diskCheck,
    publicUrlCheck,
    getBackupHealthCheck(settingsRow),
    getEmailHealthCheck(settingsRow),
    getStripeHealthCheck(settingsRow),
    getErrorTrackingHealthCheck()
  ]
}

// The fingerprint is safe to render because it is one-way and truncated: eight hex characters of
// a SHA-256 digest identify which key an instance runs without carrying enough of it to be worth
// attacking. It exists so an operator can tell two instances apart by eye, and nothing compares it
// programmatically.
//
// It is deliberately not the archive fingerprint. `scripts/core/archive/header.ts`'s
// `computeKeyFingerprint` digests the decoded 32-byte key and keeps 16 bytes, while this digests
// the base64 *string* and keeps 4, so the two values never match for the same key and neither can
// be checked against the other. Making them comparable is a format change to the archive header,
// not an edit here.
export function getSystemInfo(): SystemInfo {
  return {
    version: pkg.version,
    encryptionFingerprint: createHash("sha256")
      .update(env.REMIT_ENCRYPTION_KEY)
      .digest("hex")
      .slice(0, 8),
    releaseLinks: getReleaseLinks(pkg.repository.url)
  }
}

// The journal against what the database records as applied. Exported because the development server
// reports the same drift at boot through `startupChecks.ts`, and a second reading of the journal
// would be a second definition of "behind".
export async function getMigrationDrift(): Promise<MigrationDrift> {
  const journalRaw = await readFile(MIGRATIONS_JOURNAL_PATH, "utf8")
  const journal = JSON.parse(journalRaw) as { entries?: unknown[] }
  const expectedCount = Array.isArray(journal.entries) ? journal.entries.length : 0

  const rows = (await database.execute(
    sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`
  )) as unknown as Array<{ count: number }>
  const appliedCount = Number(rows[0]?.count ?? 0)

  return {
    drift: evaluateMigrationDrift({ appliedCount, expectedCount }),
    appliedCount,
    expectedCount
  }
}

async function getDatabaseHealthCheck(): Promise<HealthCheckResult> {
  const result = await checkDatabaseConnectivity()

  if (result.ok) {
    return {
      id: "database",
      category: "core",
      title: t("health.checks.database.title"),
      status: "healthy",
      summary: t("health.checks.database.reachable"),
      detail: t("health.checks.database.reachableDetail"),
      countsAsIssue: false
    }
  }

  logger.error(
    { action: "getDatabaseHealthCheck", check: "database", err: result.error },
    "Database health check failed"
  )

  return {
    id: "database",
    category: "core",
    title: t("health.checks.database.title"),
    status: "error",
    summary: t("health.checks.database.unavailable"),
    detail: t("health.checks.database.unavailableDetail"),
    countsAsIssue: true
  }
}

async function getSettingsForHealth(): Promise<SettingsRow | null> {
  try {
    return (await readHealthSettings()) ?? null
  } catch (error) {
    logger.error(
      { action: "getSettingsForHealth", entityType: "settings", err: error },
      "Health settings lookup failed"
    )

    return null
  }
}

async function readHealthSettings() {
  return await database.query.settings.findFirst({
    columns: {
      backupDestination: true,
      backupLastFailureAt: true,
      backupLastFailureReason: true,
      backupLastSuccessAt: true,
      backupS3Bucket: true,
      backupS3Region: true,
      backupS3Endpoint: true,
      backupS3AccessKey: true,
      backupS3SecretKey: true,
      emailProvider: true,
      emailTestSendAt: true,
      resendApiKey: true,
      smtpHost: true,
      smtpPass: true,
      smtpPort: true,
      smtpUser: true,
      stripePublishableKey: true,
      stripeSecretKey: true,
      stripeTestConnectionAt: true
    }
  })
}

function getEmailHealthCheck(settingsRow: SettingsRow | null): HealthCheckResult {
  const health = evaluateEmailHealth({
    hasSettingsRow: Boolean(settingsRow),
    isConfigured: settingsRow ? isEmailConfigured(settingsRow) : false,
    hasSuccessfulTest: Boolean(settingsRow?.emailTestSendAt)
  })

  if (health === "notSetup") {
    return {
      id: "email",
      category: "integrations",
      title: t("health.checks.email.title"),
      status: "notSetup",
      summary: t("health.checks.email.notConfigured"),
      detail: t("health.checks.email.notConfiguredDetail"),
      countsAsIssue: false,
      actionLabel: t("health.actions.configureEmail"),
      actionHref: "/settings/email"
    }
  }

  const provider = settingsRow?.emailProvider === "smtp" ? "SMTP" : "Resend"

  if (health === "healthy" && settingsRow?.emailTestSendAt) {
    return {
      id: "email",
      category: "integrations",
      title: t("health.checks.email.title"),
      status: "healthy",
      summary: t("health.checks.email.testedOk", {
        date: formatDate(settingsRow.emailTestSendAt, { locale: getHealthLocale() })
      }),
      detail: t("health.checks.email.testedDetail", { provider }),
      countsAsIssue: false
    }
  }

  return {
    id: "email",
    category: "integrations",
    title: t("health.checks.email.title"),
    status: "attention",
    summary: t("health.checks.email.configured"),
    detail: t("health.checks.email.configuredDetail", { provider }),
    countsAsIssue: false,
    actionLabel: t("health.actions.configureEmail"),
    actionHref: "/settings/email"
  }
}

function getStripeHealthCheck(settingsRow: SettingsRow | null): HealthCheckResult {
  const health = evaluateStripeHealth({
    hasSettingsRow: Boolean(settingsRow),
    isConfigured: Boolean(settingsRow?.stripePublishableKey && settingsRow?.stripeSecretKey),
    hasSuccessfulTest: Boolean(settingsRow?.stripeTestConnectionAt)
  })

  if (health === "optional") {
    return {
      id: "stripe",
      category: "integrations",
      title: t("health.checks.stripe.title"),
      status: "optional",
      summary: t("health.checks.stripe.notConfigured"),
      detail: t("health.checks.stripe.notConfiguredDetail"),
      countsAsIssue: false,
      actionLabel: t("health.actions.configurePayments"),
      actionHref: "/settings/payment"
    }
  }

  if (health === "healthy" && settingsRow?.stripeTestConnectionAt) {
    return {
      id: "stripe",
      category: "integrations",
      title: t("health.checks.stripe.title"),
      status: "healthy",
      summary: t("health.checks.stripe.testedOk", {
        date: formatDate(settingsRow.stripeTestConnectionAt, { locale: getHealthLocale() })
      }),
      detail: t("health.checks.stripe.testedDetail"),
      countsAsIssue: false
    }
  }

  return {
    id: "stripe",
    category: "integrations",
    title: t("health.checks.stripe.title"),
    status: "attention",
    summary: t("health.checks.stripe.configured"),
    detail: t("health.checks.stripe.configuredDetail"),
    countsAsIssue: false,
    actionLabel: t("health.actions.configurePayments"),
    actionHref: "/settings/payment"
  }
}

// A boolean is all this reads: the DSN holds the receiver's key and is never rendered or returned.
// Delivery is not probed, because a test event would put something in the operator's receiver that
// no failure caused, and whether the last real one arrived is known only to the process that sent
// it — the worker's is in another container.
function getErrorTrackingHealthCheck(): HealthCheckResult {
  if (!env.SENTRY_DSN) {
    return {
      id: "error-tracking",
      category: "integrations",
      title: t("health.checks.errorTracking.title"),
      status: "optional",
      summary: t("health.checks.errorTracking.notConfigured"),
      detail: t("health.checks.errorTracking.notConfiguredDetail"),
      countsAsIssue: false
    }
  }

  return {
    id: "error-tracking",
    category: "integrations",
    title: t("health.checks.errorTracking.title"),
    status: "info",
    summary: t("health.checks.errorTracking.configured"),
    detail: t("health.checks.errorTracking.configuredDetail"),
    countsAsIssue: false
  }
}

function getBackupHealthCheck(settingsRow: SettingsRow | null): HealthCheckResult {
  const lastSuccessAt = settingsRow?.backupLastSuccessAt ?? null
  const backupStatus = getBackupStatusFields(settingsRow)

  if (!lastSuccessAt) {
    return {
      id: "backup",
      category: "safety",
      title: t("health.checks.backup.title"),
      status: "attention",
      summary: t("health.checks.backup.missing"),
      ...backupStatus,
      detail: t("health.checks.backup.frequencyDetail"),
      countsAsIssue: true
    }
  }

  const freshness = evaluateBackupFreshness({
    lastSuccessAt,
    now: new Date(),
    warningAgeMs: BACKUP_WARNING_AGE_MS
  })

  if (freshness === "stale") {
    return {
      id: "backup",
      category: "safety",
      title: t("health.checks.backup.title"),
      status: "attention",
      summary: t("health.checks.backup.lastSuccess", {
        date: formatDate(lastSuccessAt, { locale: getHealthLocale() })
      }),
      ...backupStatus,
      detail: t("health.checks.backup.staleDetail"),
      countsAsIssue: true
    }
  }

  return {
    id: "backup",
    category: "safety",
    title: t("health.checks.backup.title"),
    status: "healthy",
    summary: t("health.checks.backup.lastSuccess", {
      date: formatDate(lastSuccessAt, { locale: getHealthLocale() })
    }),
    ...backupStatus,
    detail: t("health.checks.backup.freshDetail"),
    countsAsIssue: false
  }
}

function getBackupStatusFields(
  settingsRow: SettingsRow | null
): Pick<
  HealthCheckResult,
  "backupDestination" | "backupLastFailureAt" | "backupLastFailureReason" | "backupLastSuccessAt"
> {
  return {
    backupDestination: settingsRow?.backupDestination ?? "local",
    backupLastFailureAt: settingsRow?.backupLastFailureAt?.toISOString(),
    backupLastFailureReason: settingsRow?.backupLastFailureReason ?? undefined,
    backupLastSuccessAt: settingsRow?.backupLastSuccessAt?.toISOString()
  }
}

async function getDiskUsageHealthCheck(): Promise<HealthCheckResult> {
  try {
    await mkdir(DATA_DIR, { recursive: true })

    const stats = await statfs(DATA_DIR)
    const diskUsage = evaluateDiskUsage({
      availableBytes: stats.bavail * stats.bsize,
      totalBytes: stats.blocks * stats.bsize,
      availableInodes: stats.ffree,
      totalInodes: stats.files
    })

    const locale = getHealthLocale()

    return {
      id: "disk",
      category: "core",
      title: t("health.checks.disk.title"),
      status: diskUsage.needsAttention ? "attention" : "healthy",
      summary: t("health.checks.disk.used", { percent: diskUsage.usedPercent.toFixed(1) }),
      detail: getDiskUsageDetail(diskUsage, locale),
      countsAsIssue: diskUsage.needsAttention
    }
  } catch (error) {
    logger.error(
      { action: "getDiskUsageHealthCheck", check: "disk", err: error },
      "Disk usage health check failed"
    )

    return {
      id: "disk",
      category: "core",
      title: t("health.checks.disk.title"),
      status: "attention",
      summary: t("health.checks.disk.unavailable"),
      detail: t("health.checks.disk.unavailableDetail"),
      countsAsIssue: true
    }
  }
}

function getDiskUsageDetail(
  diskUsage: ReturnType<typeof evaluateDiskUsage>,
  locale: string
): string {
  if (diskUsage.attentionReason === "inodes") {
    return t("health.checks.disk.highInodesDetail", {
      available: diskUsage.availableInodes,
      total: diskUsage.totalInodes
    })
  }

  const space = {
    available: formatBytes(diskUsage.availableBytes, locale),
    total: formatBytes(diskUsage.totalBytes, locale)
  }

  return diskUsage.attentionReason === "space"
    ? t("health.checks.disk.highUsageDetail", space)
    : t("health.checks.disk.usageDetail", space)
}

async function getMigrationsHealthCheck(): Promise<HealthCheckResult> {
  try {
    const { drift, appliedCount, expectedCount } = await getMigrationDrift()

    if (drift === "pending") {
      return {
        id: "migrations",
        category: "core",
        title: t("health.checks.migrations.title"),
        status: "error",
        summary: t("health.checks.migrations.pending", {
          count: expectedCount - appliedCount
        }),
        detail: t("health.checks.migrations.pendingDetail"),
        countsAsIssue: true
      }
    }

    if (drift === "ahead") {
      return {
        id: "migrations",
        category: "core",
        title: t("health.checks.migrations.title"),
        status: "attention",
        summary: t("health.checks.migrations.ahead"),
        detail: t("health.checks.migrations.aheadDetail"),
        countsAsIssue: true
      }
    }

    return {
      id: "migrations",
      category: "core",
      title: t("health.checks.migrations.title"),
      status: "healthy",
      summary: t("health.checks.migrations.upToDate", { count: appliedCount }),
      detail: t("health.checks.migrations.upToDateDetail"),
      countsAsIssue: false
    }
  } catch (error) {
    logger.error(
      { action: "getMigrationsHealthCheck", check: "migrations", err: error },
      "Migrations health check failed"
    )

    return {
      id: "migrations",
      category: "core",
      title: t("health.checks.migrations.title"),
      status: "attention",
      summary: t("health.checks.migrations.unavailable"),
      detail: t("health.checks.migrations.unavailableDetail"),
      countsAsIssue: true
    }
  }
}

async function getPublicUrlHealthCheck(): Promise<HealthCheckResult> {
  const configuredUrl = env.REMIT_PUBLIC_URL

  if (!evaluatePublicUrl(configuredUrl)) {
    return {
      id: "public-url",
      category: "core",
      title: t("health.checks.publicUrl.title"),
      status: "attention",
      summary: t("health.checks.publicUrl.invalid"),
      detail: t("health.checks.publicUrl.invalidDetail"),
      countsAsIssue: true
    }
  }

  const origin = new URL(configuredUrl).origin
  const failure = await probePublicUrl(configuredUrl)

  if (failure === "untrustedCertificate") {
    return {
      id: "public-url",
      category: "core",
      title: t("health.checks.publicUrl.title"),
      status: "info",
      summary: t("health.checks.publicUrl.untrustedCertificate", { origin }),
      detail: t("health.checks.publicUrl.untrustedCertificateDetail"),
      countsAsIssue: false
    }
  }

  if (failure === "unreachable") {
    return {
      id: "public-url",
      category: "core",
      title: t("health.checks.publicUrl.title"),
      status: "attention",
      summary: t("health.checks.publicUrl.unreachable", { origin }),
      detail: t("health.checks.publicUrl.unreachableDetail"),
      countsAsIssue: false
    }
  }

  return {
    id: "public-url",
    category: "core",
    title: t("health.checks.publicUrl.title"),
    status: "healthy",
    summary: origin,
    detail: t("health.checks.publicUrl.detail"),
    countsAsIssue: false
  }
}

// Certificate verification stays on. Turning it off would make the check pass for exactly the
// deployments it exists to describe, and would be one setting away from a server-side fetch that
// trusts anything; the untrusted state is reported for what it is instead.
async function probePublicUrl(url: string): Promise<PublicUrlProbeFailure | null> {
  try {
    await fetch(url, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(PUBLIC_URL_PROBE_TIMEOUT_MS)
    })

    return null
  } catch (error) {
    return classifyPublicUrlProbeFailure(getErrorCauseCode(error))
  }
}

// Node's fetch throws one `TypeError("fetch failed")` for every network failure and carries the
// socket's or the TLS layer's own code on `cause`, which is the only place the two can be told apart.
function getErrorCauseCode(error: unknown): string | null {
  if (!(error instanceof Error) || typeof error.cause !== "object" || error.cause === null) {
    return null
  }

  const code = (error.cause as { code?: unknown }).code

  return typeof code === "string" ? code : null
}
