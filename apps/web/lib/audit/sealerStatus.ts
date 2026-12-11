import { logger } from "@/lib/logger"

import { getRateLimitConnection } from "@/lib/rateLimit"

// What the sealer's last pass found, kept in Redis for the reason `writeFailures.ts` gives: the
// sealer runs in the worker, and the scrape that reports it is answered by the app.
// `features/auditChain/systemWrites.ts` writes it after every pass that held the sealer's lock has
// committed, and `lib/metrics/collectMetrics.ts` reads it.
const AUDIT_SEALER_STATUS_KEY = "remit:metrics:audit_sealer"

// `oldestUnsealedAt` is in seconds since the Unix epoch, null when the pass left no row unsealed.
// It is stored rather than an age so a lag the last pass left keeps growing at scrape time while
// no pass runs; a pass that left none leaves the lag at 0 however long the worker is down.
export type AuditSealerStatus = {
  unsealedRows: number
  oldestUnsealedAt: number | null
  stalled: boolean
}

// Never throws: a Redis hiccup while recording must not fail the pass that already committed its
// seals. The rate limiter's client gives up within half a second, so a pass never waits out an
// outage either.
export async function recordAuditSealerStatus(status: AuditSealerStatus): Promise<void> {
  try {
    const client = await getRateLimitConnection()

    await client.hset(AUDIT_SEALER_STATUS_KEY, {
      unsealed_rows: status.unsealedRows,
      oldest_unsealed_at: status.oldestUnsealedAt ?? "",
      stalled: status.stalled ? 1 : 0
    })
  } catch (error) {
    logger.warn(
      { action: "recordAuditSealerStatus", err: error },
      "Audit sealer status not recorded"
    )
  }
}

// Null until the sealer has recorded a pass.
export async function readAuditSealerStatus(): Promise<AuditSealerStatus | null> {
  const client = await getRateLimitConnection()
  const fields = await client.hgetall(AUDIT_SEALER_STATUS_KEY)

  if (fields.unsealed_rows === undefined) return null

  const unsealedRows = Number(fields.unsealed_rows)
  const oldestUnsealedAt = Number(fields.oldest_unsealed_at || Number.NaN)

  return {
    unsealedRows: Number.isSafeInteger(unsealedRows) && unsealedRows >= 0 ? unsealedRows : 0,
    oldestUnsealedAt:
      Number.isSafeInteger(oldestUnsealedAt) && oldestUnsealedAt > 0 ? oldestUnsealedAt : null,
    stalled: fields.stalled === "1"
  }
}
