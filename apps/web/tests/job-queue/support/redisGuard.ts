import { appendFileSync } from "node:fs"
import { createRequire } from "node:module"
import { Socket } from "node:net"

// Set to a file path, a support process (`crashWorker.ts`, `connectionWorker.ts`,
// `rateLimitWorker.ts`) installs the guard as well and appends each trip to that file, one JSON
// object a line: an in-process guard does not reach a child, and a child killed with SIGKILL reports
// nothing on its way out.
export const REDIS_GUARD_LOG_VARIABLE = "QUEUE_SPIKE_REDIS_GUARD_LOG"

// The development stack's Redis and the test stack's.
const REDIS_PORTS = new Set([6379, 6380])

export type RedisGuardTrip = {
  mechanism: "construct" | "clusterConnect" | "socket"
  detail: string
}

export type RedisGuard = {
  ioredisPaths: string[]
  trips(): RedisGuardTrip[]
  uninstall(): void
}

export class RedisRefusedError extends Error {}

type Method = (this: unknown, ...args: unknown[]) => unknown

// `vi.mock` cannot reach the `ioredis` BullMQ imports, since Vitest leaves node_modules to Node, so
// the guard patches the module instance itself, every copy the suite can resolve: the one this
// package resolves and the one BullMQ's package resolves. Construction is refused at
// `parseOptions`, the first call `Redis`'s constructor makes, so a lazily connecting client is
// refused too; a `Cluster` creates its node clients through that same constructor when it
// connects. Any other Redis client is caught at the socket: a connection to a Redis port is refused
// whatever library opens it.
export function installRedisGuard(tripLogPath?: string): RedisGuard {
  const trips: RedisGuardTrip[] = []
  const ioredisPaths = resolveIoredisPaths()
  const requireHere = createRequire(import.meta.url)

  function refuse(mechanism: RedisGuardTrip["mechanism"], detail: string): never {
    const trip = { mechanism, detail }

    trips.push(trip)

    if (tripLogPath) {
      appendFileSync(tripLogPath, `${JSON.stringify({ ...trip, pid: process.pid })}\n`)
    }

    throw new RedisRefusedError(`Redis is refused in this process (${mechanism}: ${detail})`)
  }

  const restores = ioredisPaths.flatMap((path) => {
    const { redisPrototype, clusterPrototype } = toIoredisPrototypes(requireHere(path), path)

    return [
      replaceMethod(redisPrototype, "parseOptions", () => () => refuse("construct", path)),
      replaceMethod(clusterPrototype, "connect", () => () => refuse("clusterConnect", path))
    ]
  })

  restores.push(
    replaceMethod(
      Socket.prototype,
      "connect",
      (original) =>
        function guardedConnect(this: unknown, ...args: unknown[]) {
          const port = toPort(args)

          if (port !== null && REDIS_PORTS.has(port)) refuse("socket", `port ${port}`)

          return Reflect.apply(original, this, args)
        }
    )
  )

  return {
    ioredisPaths,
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

export function resolveIoredisPaths(): string[] {
  const requireHere = createRequire(import.meta.url)
  const requireFromBullmq = createRequire(requireHere.resolve("bullmq/package.json"))

  return [...new Set([requireHere.resolve("ioredis"), requireFromBullmq.resolve("ioredis")])]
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
