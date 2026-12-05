import { sql } from "drizzle-orm"

import { type RateLimitAdapter } from "@/lib/rateLimit"

import { database } from "@/tests/integration/database"

import { rateLimitWindows } from "./spikeSchemas"

// A fixed window counted in one statement, as `lib/rateLimit/redisAdapter.ts` counts it in one
// script. The upsert locks the key's row, so concurrent consumes on one key, from any process, queue
// behind each other and each reads the count the one before it wrote: two can never both see the
// counter below the limit. The window opens at the first consume in it and only that consume sets
// `reset_at`, so later ones never extend it. `clock_timestamp()` rather than `now()`, which is the
// time the statement's transaction began, before it waited for the lock.
export function createPostgresRateLimitAdapter(): RateLimitAdapter {
  return {
    async consume(key, max, windowMs) {
      const windowEnd = sql`clock_timestamp() + make_interval(secs => ${windowMs / 1_000})`
      const isWindowOver = sql`${rateLimitWindows.resetAt} <= clock_timestamp()`
      const [row] = await database
        .insert(rateLimitWindows)
        .values({ key, count: 1, resetAt: windowEnd })
        .onConflictDoUpdate({
          target: rateLimitWindows.key,
          set: {
            count: sql`CASE WHEN ${isWindowOver} THEN 1 ELSE ${rateLimitWindows.count} + 1 END`,
            resetAt: sql`CASE WHEN ${isWindowOver} THEN ${windowEnd} ELSE ${rateLimitWindows.resetAt} END`
          }
        })
        .returning({ count: rateLimitWindows.count, resetAt: rateLimitWindows.resetAt })

      if (!row) throw new Error(`The rate-limit window for ${key} was not written`)

      return {
        allowed: row.count <= max,
        remaining: Math.max(0, max - row.count),
        resetAt: row.resetAt
      }
    }
  }
}
