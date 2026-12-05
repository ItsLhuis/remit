import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { availableParallelism, cpus, release, totalmem, type, version } from "node:os"
import { dirname, join } from "node:path"

import { sql } from "drizzle-orm"

import IORedis from "ioredis"

import { database } from "@/tests/integration/database"

import { requireEnvironmentVariable } from "./queueArm"

const REPORTED_PACKAGES = ["bullmq", "pg-boss", "pg", "postgres", "drizzle-orm", "ioredis"]

// The test stack's containers, found by the port docker-compose.test.yml publishes rather than by
// name, so a renamed Compose project still reports the containers the suite talks to.
const TEST_STACK_PORTS = { postgres: 5433, redis: 6380 }

const BYTES_PER_GIB = 1024 ** 3

export type LatencySummary = {
  count: number
  p50: number
  p95: number
  p99: number
  max: number
}

export type ReportRow = [label: string, value: string]

// Nearest-rank percentiles, to a tenth of a millisecond: the commit-latency and limiter thresholds
// are a few milliseconds, which whole milliseconds would blur.
export function summarizeLatencies(latenciesMs: number[]): LatencySummary {
  const sorted = latenciesMs.toSorted((left, right) => left - right)
  const at = (quantile: number): number => {
    const value = sorted[Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1)]

    return Math.round((value ?? Number.NaN) * 10) / 10
  }

  return { count: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}

export function formatLatency({ p50, p95, p99 }: LatencySummary): string {
  return `${p50} / ${p95} / ${p99}`
}

export function formatTable(title: string, header: string[], rows: string[][]): string {
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => (row[column] ?? "").length))
  )
  const line = (cells: string[]): string =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ")} |`

  return [
    title,
    line(header),
    line(widths.map((width) => "-".repeat(width))),
    ...rows.map(line)
  ].join("\n")
}

// Read once per load file and printed with its numbers: the host, the Docker engine and the virtual
// machine it runs in (Docker Desktop's limits, not the host's, bound the database), the test stack's
// images and servers, and the library versions resolved from `apps/web`.
export async function readHostReport(): Promise<ReportRow[]> {
  const [cpu] = cpus()
  const postgresVersion = await readPostgresVersion()
  const redisVersion = await readRedisVersion()

  return [
    ["CPU", `${cpu?.model ?? "unknown"}, ${availableParallelism()} logical cores`],
    ["Memory", `${(totalmem() / BYTES_PER_GIB).toFixed(1)} GiB`],
    ["OS", `${version()} (${type()} ${release()})`],
    ["Node", process.version],
    [
      "Docker engine",
      runDocker(["version", "--format", "{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}"])
    ],
    ["Docker VM", readDockerVm()],
    ["Postgres container", describeContainer(TEST_STACK_PORTS.postgres)],
    ["Postgres server", postgresVersion],
    ["Redis container", describeContainer(TEST_STACK_PORTS.redis)],
    ["Redis server", redisVersion],
    ...REPORTED_PACKAGES.map((name): ReportRow => [name, readPackageVersion(name)])
  ]
}

export function formatHostReport(rows: ReportRow[]): string {
  return formatTable(
    "Host and versions",
    ["Item", "Value"],
    rows.map(([label, value]) => [label, value])
  )
}

async function readPostgresVersion(): Promise<string> {
  const [row] = await database.execute<{ server_version: string }>(sql`SHOW server_version`)

  return row?.server_version ?? "unknown"
}

async function readRedisVersion(): Promise<string> {
  const redis = new IORedis(requireEnvironmentVariable("REDIS_URL"), { lazyConnect: true })

  try {
    await redis.connect()

    const info = await redis.info("server")

    return /^redis_version:(.+)$/m.exec(info)?.[1]?.trim() ?? "unknown"
  } finally {
    redis.disconnect()
  }
}

function readDockerVm(): string {
  const [cores = "?", memory = "0", system = "?", kernel = "?"] = runDocker([
    "info",
    "--format",
    "{{.NCPU}}|{{.MemTotal}}|{{.OperatingSystem}}|{{.KernelVersion}}"
  ]).split("|")

  return `${system}, kernel ${kernel}, ${cores} CPUs, ${(Number(memory) / BYTES_PER_GIB).toFixed(1)} GiB`
}

function describeContainer(port: number): string {
  const [name = "", image = "unknown"] = runDocker([
    "ps",
    "--filter",
    `publish=${port}`,
    "--format",
    "{{.Names}}|{{.Image}}"
  ]).split("|")
  const imageId = name ? runDocker(["inspect", "--format", "{{.Image}}", name]) : "unknown"

  return `${image} (${imageId.slice(0, 19)}), ${name || "not found"} on ${port}`
}

function runDocker(args: string[]): string {
  try {
    return execFileSync("docker", args, { encoding: "utf8" }).trim()
  } catch {
    return "unavailable"
  }
}

// A package's `exports` may not expose its `package.json`, so the walk starts at the entry point it
// resolves to and climbs to the manifest that names it.
function readPackageVersion(name: string): string {
  const require = createRequire(import.meta.url)
  let directory = dirname(require.resolve(name))

  while (directory !== dirname(directory)) {
    const manifestPath = join(directory, "package.json")

    if (existsSync(manifestPath)) {
      const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"))

      if (isManifestOf(manifest, name)) return manifest.version
    }

    directory = dirname(directory)
  }

  return "unknown"
}

function isManifestOf(manifest: unknown, name: string): manifest is { version: string } {
  return (
    typeof manifest === "object" &&
    manifest !== null &&
    "name" in manifest &&
    manifest.name === name &&
    "version" in manifest &&
    typeof manifest.version === "string"
  )
}
