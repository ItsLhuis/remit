import { appendFileSync } from "node:fs"
import { createRequire } from "node:module"
import { Socket } from "node:net"

// Set to a file path, a support process (`crashWorker.ts`, `connectionWorker.ts`,
// `rateLimitWorker.ts`, `redisClientWorker.ts`) installs the guard as well and appends each trip to
// that file, one JSON object a line: an in-process guard does not reach a child, and a child killed
// with SIGKILL reports nothing on its way out.
export const REDIS_GUARD_LOG_VARIABLE = "QUEUE_SPIKE_REDIS_GUARD_LOG"

// The development stack's Redis and the test stack's.
export const REDIS_PORTS: readonly number[] = [6379, 6380]

export type RedisGuardTrip = {
  mechanism: "construct" | "clusterConnect" | "socket"
  detail: string
}

export type RedisGuard = {
  ioredisPath: string
  trips(): RedisGuardTrip[]
  uninstall(): void
}

export class RedisRefusedError extends Error {}

type Method = (this: unknown, ...args: unknown[]) => unknown

// `vi.mock` cannot reach a module Vitest leaves to Node, nor a support process that runs outside
// Vitest, so the guard patches the `ioredis` module instance `apps/web` resolves, the one every
// importer of `ioredis` here shares (pg-boss has no Redis dependency). Construction is refused at
// `parseOptions`, the first call `Redis`'s constructor makes, so a lazily connecting client is
// refused too; a `Cluster` creates its node clients through that same constructor when it
// connects. Any other Redis client is caught at the socket: a connection to a Redis port is refused
// whatever library opens it.
export function installRedisGuard(tripLogPath?: string): RedisGuard {
  const trips: RedisGuardTrip[] = []
  const requireHere = createRequire(import.meta.url)
  const ioredisPath = requireHere.resolve("ioredis")

  function refuse(mechanism: RedisGuardTrip["mechanism"], detail: string): never {
    const trip = { mechanism, detail }

    trips.push(trip)

    if (tripLogPath) {
      appendFileSync(tripLogPath, `${JSON.stringify({ ...trip, pid: process.pid })}\n`)
    }

    throw new RedisRefusedError(`Redis is refused in this process (${mechanism}: ${detail})`)
  }

  const { redisPrototype, clusterPrototype } = toIoredisPrototypes(
    requireHere(ioredisPath),
    ioredisPath
  )
  const restores = [
    replaceMethod(redisPrototype, "parseOptions", () => () => refuse("construct", ioredisPath)),
    replaceMethod(clusterPrototype, "connect", () => () => refuse("clusterConnect", ioredisPath)),
    replaceMethod(
      Socket.prototype,
      "connect",
      (original) =>
        function guardedConnect(this: unknown, ...args: unknown[]) {
          const port = toPort(args)

          if (port !== null && REDIS_PORTS.includes(port)) refuse("socket", `port ${port}`)

          return Reflect.apply(original, this, args)
        }
    )
  ]

  return {
    ioredisPath,
    trips: () => [...trips],
    uninstall() {
      for (const restore of restores.toReversed()) restore()
    }
  }
}

export function installRedisGuardFromEnvironment(): void {
  const tripLogPath = process.env[REDIS_GUARD_LOG_VARIABLE]

  if (tripLogPath) installRedisGuard(tripLogPath)
}

function toIoredisPrototypes(
  loaded: unknown,
  path: string
): { redisPrototype: object; clusterPrototype: object } {
  const redisPrototype = toPrototype(loaded, "Redis")
  const clusterPrototype = toPrototype(loaded, "Cluster")

  if (!redisPrototype || !clusterPrototype) {
    throw new Error(`${path} does not export ioredis's Redis and Cluster`)
  }

  return { redisPrototype, clusterPrototype }
}

function toPrototype(loaded: unknown, exportName: string): object | null {
  if (loaded === null || (typeof loaded !== "object" && typeof loaded !== "function")) return null

  const constructor: unknown = Reflect.get(loaded, exportName)

  if (typeof constructor !== "function") return null

  const prototype: unknown = Reflect.get(constructor, "prototype")

  return typeof prototype === "object" && prototype !== null ? prototype : null
}

// Fails loudly when the method is gone, so an ioredis upgrade that renames it cannot leave the
// guard installed and silently refusing nothing.
function replaceMethod(
  target: object,
  name: string,
  makeReplacement: (original: Method) => Method
): () => void {
  const original: unknown = Reflect.get(target, name)

  if (typeof original !== "function") throw new Error(`There is no method "${name}" to guard`)

  const originalMethod: Method = function (this: unknown, ...args: unknown[]) {
    return Reflect.apply(original, this, args)
  }

  Reflect.set(target, name, makeReplacement(originalMethod))

  return () => {
    Reflect.set(target, name, original)
  }
}

// `Socket#connect` takes a port, an options object, or the normalised `[options, callback]` array
// `net.createConnection` passes it.
function toPort(args: unknown[]): number | null {
  const [first] = args
  const options: unknown = Array.isArray(first) ? first[0] : first

  if (typeof options === "number") return options

  if (typeof options === "string") return /^\d+$/.test(options) ? Number(options) : null

  if (typeof options !== "object" || options === null || !("port" in options)) return null

  const port = Number(options.port)

  return Number.isInteger(port) ? port : null
}
