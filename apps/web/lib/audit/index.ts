import { logger } from "@/lib/logger"

import { countRateLimitTrip } from "@/lib/rateLimit"

import { database } from "@/database"
import { auditLogs } from "@/database/schema"

import { type AuditActor } from "./actor"
import { type RateLimitTripLocation } from "./events"
import { writeAuditEntryBestEffort } from "./writeAuditEntry"

export {
  jobAuditActor,
  type AuditActor,
  type AuditAuthMethod,
  type AuditSignInMethod
} from "./actor"
export { type AuditEventMap, type AuditEventName } from "./events"
export {
  AuditMetadataError,
  parseAuditMetadata,
  type AuditMetadataObject,
  type AuditMetadataValue
} from "./metadata"
export { buildAuditRow, type AuditEntryInput, type AuditRow, type AuditTarget } from "./row"
export { writeAuditEntry, writeAuditEntryBestEffort, type AuditExecutor } from "./writeAuditEntry"
export { readAuditWriteFailureCount } from "./writeFailures"

export type AuditEvent =
  | "auth.login.password_verified"
  | "auth.login.succeeded"
  | "auth.login.failed"
  | "auth.password.changed"
  | "auth.totp.reconfigure_started"
  | "auth.totp.reconfigured"
  | "auth.totp.disable_refused"
  | "auth.backup_code.consumed"
  | "auth.backup_codes.regenerated"
  | "auth.password_reset.email_requested"
  | "auth.password_reset.cli_issued"
  | "auth.rate_limit.tripped"

export type WriteAuditOptions = {
  actorUserId?: string | null
  actorRole?: "owner" | "accountant" | "assistant" | null
  targetEntityType?: string | null
  targetEntityId?: string | null
  metadata?: Record<string, unknown>
  ipAddress?: string | null
  userAgent?: string | null
}

export async function writeAudit(
  event: AuditEvent | string,
  options: WriteAuditOptions = {}
): Promise<void> {
  try {
    await database.insert(auditLogs).values({
      event,
      actorUserId: options.actorUserId ?? null,
      actorRole: options.actorRole ?? null,
      targetEntityType: options.targetEntityType ?? null,
      targetEntityId: options.targetEntityId ?? null,
      metadata: options.metadata ?? null,
      ipAddress: options.ipAddress ?? null,
      userAgent: options.userAgent ?? null
    })
  } catch (error) {
    // Swallowed deliberately: audit writes sit inside auth flows, and a failing insert must not
    // block a login, a password change or a rate-limit rejection from completing. The trade is
    // explicit — a lost audit entry is preferred over a denial of service on the flow it records,
    // and the logger line is the only remaining trace when that happens.
    logger.error({ action: "writeAudit", event, err: error }, "Audit log insert failed")
  }
}

export type RateLimitTrip = {
  // The key and window the refusing limiter counted under, so a trip is windowed exactly as the
  // limit that refused it.
  key: string
  windowMs: number
}

export type RateLimitTripEntry = {
  // Omitted, the refused caller is `anonymous`: a limit refuses before any credential is checked,
  // except one keyed on a token already authenticated, whose site names it.
  actor?: AuditActor
  metadata: RateLimitTripLocation
  ipAddress?: string | null
  userAgent?: string | null
}

// Windowed because a row per refused request would make a flood from one address a flood of rows in
// a table nothing may prune (`audit_logs` is insert-only). The first refusal of each window writes
// the entry and the rest are only counted; the next entry for the key carries how many the previous
// window suppressed (`lib/rateLimit/tripWindow.ts`). Every site that refuses on a rate limit goes
// through here, so no site can fall back to a row per request.
export async function writeRateLimitTripAudit(
  trip: RateLimitTrip,
  entry: RateLimitTripEntry
): Promise<void> {
  const decision = await countRateLimitTrip(trip.key, trip.windowMs)

  if (!decision.write) return

  await writeAuditEntryBestEffort("auth.rate_limit.tripped", {
    actor: entry.actor ?? { type: "anonymous" },
    ipAddress: entry.ipAddress,
    userAgent: entry.userAgent,
    metadata: {
      ...entry.metadata,
      suppressedSincePreviousEntry: decision.suppressedSincePreviousEntry
    }
  })
}
