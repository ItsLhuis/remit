// @vitest-environment node

import { spawnSync, type SpawnSyncReturns } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { expect, onTestFinished, test } from "vitest"

const repoRoot = fileURLToPath(new URL("../../", import.meta.url))

// Left out so a developer's own settings cannot move the paths under test or add Compose files.
const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) =>
      !name.startsWith("COMPOSE_") &&
      name !== "REMIT_AUDIT_DIR" &&
      name !== "REMIT_AUDIT_SIGNING_KEY_PATH" &&
      name !== "REMIT_DATA_DIR"
  )
)

// What `docker compose up` does with a missing file secret depends on the daemon, so each test
// asserts one daemon's outcome and skips on the other, or without a daemon.
const daemonOperatingSystem = readDaemonOperatingSystem()
const dockerDesktop = "Docker Desktop"

function readDaemonOperatingSystem(): string | undefined {
  const result = spawnSync("docker", ["info", "--format", "{{.OperatingSystem}}"], {
    encoding: "utf8",
    env: environment
  })

  return result.status === 0 ? result.stdout.trim() : undefined
}

function read(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8").replaceAll("\r\n", "\n")
}

// The worker's own image is too large for one test, so the override swaps in the `redis` image the
// Compose file already runs, which has a shell, and asks it what the secret's path holds. Everything
// else, the secret declaration included, is `docker-compose.yml` as shipped.
function smallImage(): string {
  const image = /^ {2}redis:\n {4}image: (\S+)$/m.exec(read("docker-compose.yml"))?.[1]

  if (!image) throw new Error("docker-compose.yml has no redis image")

  return image
}

function isImageLocal(image: string): boolean {
  return (
    spawnSync("docker", ["image", "inspect", image], { env: environment, stdio: "ignore" })
      .status === 0
  )
}

type ComposeRun = { keyPath: string; result: SpawnSyncReturns<string> }

// `secrets/` exists before `up`, as the key helper leaves it, so a daemon can create at most the
// key's own path, which the test's user can remove from its own directory even when root owns it.
function upWithoutKey(name: string): ComposeRun {
  const directory = mkdtempSync(join(tmpdir(), "remit-missing-key-"))
  const compose = [
    "compose",
    "--project-directory",
    directory,
    "--project-name",
    `remit-missing-key-${process.pid}-${name}`,
    "-f",
    join(directory, "docker-compose.yml"),
    "-f",
    join(directory, "docker-compose.override.yml")
  ]

  onTestFinished(() => {
    spawnSync("docker", [...compose, "down", "--volumes"], { env: environment, stdio: "ignore" })
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  copyFileSync(join(repoRoot, "docker-compose.yml"), join(directory, "docker-compose.yml"))
  writeFileSync(
    join(directory, "docker-compose.override.yml"),
    [
      "services:",
      "  worker:",
      `    image: ${smallImage()}`,
      '    restart: "no"',
      '    entrypoint: ["sh", "-c"]',
      '    command: ["test -d /run/secrets/remit_audit_signing_key"]',
      ""
    ].join("\n")
  )
  mkdirSync(join(directory, "secrets"))

  const result = spawnSync(
    "docker",
    [
      ...compose,
      "up",
      "--pull",
      "never",
      "--no-deps",
      "--no-build",
      "--abort-on-container-exit",
      "--exit-code-from",
      "worker",
      "worker"
    ],
    { encoding: "utf8", env: environment }
  )

  return { keyPath: join(directory, "secrets", "audit-signing.key"), result }
}

// Backs `docs/operations/UPGRADE.md` ("What The Script Does"). A Linux engine checks a file secret's
// bind source when it creates the container, before it looks up the image, so this test needs no
// local image and runs in the `unit-tests` job of `.github/workflows/ci.yml`.
test(
  "docker compose up stops on a Linux engine when the key file is missing, and creates nothing",
  { timeout: 180_000 },
  (context) => {
    context.skip(daemonOperatingSystem === undefined, "no Docker daemon answers docker info")
    context.skip(
      daemonOperatingSystem === dockerDesktop,
      "Docker Desktop creates the missing path instead, which the Docker Desktop test asserts"
    )

    const { keyPath, result } = upWithoutKey("engine")

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(`bind source path does not exist: ${keyPath}`)
    expect(existsSync(keyPath)).toBe(false)
  }
)

// Backs `docs/operations/UPGRADE.md` ("What The Script Does"): Docker Desktop creates a directory at
// the secret's host path and mounts it, and `loadAuditSigningKey` then refuses it with EISDIR
// (`apps/web/lib/auditChain/__tests__/signingKey.test.ts`).
test(
  "docker compose up on Docker Desktop mounts a directory it creates at a missing key file's path",
  { timeout: 180_000 },
  (context) => {
    const image = smallImage()

    context.skip(daemonOperatingSystem === undefined, "no Docker daemon answers docker info")
    context.skip(
      daemonOperatingSystem !== dockerDesktop,
      `the daemon runs ${daemonOperatingSystem}, not Docker Desktop; the Linux engine test covers it`
    )
    context.skip(!isImageLocal(image), `${image} is not local, and this suite pulls no image`)

    const { keyPath, result } = upWithoutKey("desktop")

    expect(result.status, result.stderr).toBe(0)
    expect(statSync(keyPath).isDirectory()).toBe(true)
  }
)
