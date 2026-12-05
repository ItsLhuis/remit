import { performance } from "node:perf_hooks"

import { toBetterAuthRateLimitStorage } from "@/lib/rateLimit"

import { client } from "@/tests/integration/database"

import { createPostgresRateLimitAdapter } from "./postgresRateLimit"
import { installRedisGuardFromEnvironment } from "./redisGuard"
import { readCommands, reportEvent } from "./supportChannel"

// A process of its own sending rate-limited attempts, spawned by `proofs/redisFree.ts` so two
// processes, each with its own connection pool, count against one key. Arguments: `limiter` to call
// the Postgres limiter itself or `betterAuth` to go through Better Auth's `customStorage` over it
// (`toBetterAuthRateLimitStorage`), then the key, the limit and the window in milliseconds. Each
// line on stdin is a number of attempts, all sent at once; each burst is reported as `burst` with
// how many were admitted and the latency of each check.
const [through = "", key = "", max = "", windowMs = ""] = process.argv.slice(2)

installRedisGuardFromEnvironment()

const limiter = createPostgresRateLimitAdapter()
const betterAuthStorage = toBetterAuthRateLimitStorage(limiter)

async function attempt(): Promise<boolean> {
  if (through === "betterAuth") {
    const decision = await betterAuthStorage.consume(key, {
      window: Number(windowMs) / 1_000,
      max: Number(max)
    })

    return decision.allowed
  }

  const result = await limiter.consume(key, Number(max), Number(windowMs))

  return result.allowed
}

async function burst(attempts: number): Promise<void> {
  const latenciesMs: number[] = []
  const decisions = await Promise.all(
    Array.from({ length: attempts }, async () => {
      const startedAt = performance.now()
      const isAllowed = await attempt()

      latenciesMs.push(performance.now() - startedAt)

      return isAllowed
    })
  )

  reportEvent("burst", {
    attempts,
    admitted: decisions.filter(Boolean).length,
    latenciesMs
  })
}

if (through !== "limiter" && through !== "betterAuth") {
  throw new Error(`Unknown way through to the limiter "${through}"`)
}

readCommands(
  (command) => burst(Number(command)),
  () => client.end()
)

reportEvent("ready")
