import IORedis from "ioredis"

import { requireEnvironmentVariable } from "./queueArm"
import { installRedisGuardFromEnvironment } from "./redisGuard"
import { reportEvent } from "./supportChannel"

// The guard's control in a child process, spawned by `proofs/redisFree.ts` with
// `REDIS_GUARD_LOG_VARIABLE` set: it constructs a Redis client as `lib/jobs/connection.ts` does and
// reports `constructed` only if the guard let it, so a guarded child exits non-zero with a trip in
// the log and no event.
installRedisGuardFromEnvironment()

const redis = new IORedis(requireEnvironmentVariable("REDIS_URL"), {
  maxRetriesPerRequest: null,
  lazyConnect: true
})

reportEvent("constructed")
redis.disconnect()
