import { logger } from "@/lib/logger"

import { getRateLimitConnection } from "@/lib/rateLimit"

// A plain counter in Redis rather than in process memory, for the reason `lib/jobs/stats.ts` gives:
// a best-effort write can fail in the app or in the worker, and the scrape that reads the count is
// answered by the app alone.
const AUDIT_WRITE_FAILURES_KEY = "remit:metrics:audit_write_failures"

// Through the rate limiter's client, which gives up on a command within half a second, never the
// job queue's, which waits out a Redis outage: the count is taken on the sign-in request path, and
// a sign-in must not hang because the audit insert and Redis failed together. A count lost that way
// is logged, and the insert failure it would have counted is logged by its writer.
export async function recordAuditWriteFailure(): Promise<void> {
  try {
    const client = await getRateLimitConnection()

    await client.incr(AUDIT_WRITE_FAILURES_KEY)
  } catch (error) {
    logger.warn(
      { action: "recordAuditWriteFailure", err: error },
      "Audit write failure not counted"
    )
  }
}

export async function readAuditWriteFailureCount(): Promise<number> {
  const client = await getRateLimitConnection()
  const count = Number((await client.get(AUDIT_WRITE_FAILURES_KEY)) ?? 0)

  return Number.isSafeInteger(count) && count >= 0 ? count : 0
}
