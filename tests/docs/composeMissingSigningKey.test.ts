// @vitest-environment node

import { spawnSync } from "node:child_process"
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { expect, test } from "vitest"

const repoRoot = fileURLToPath(new URL("../../", import.meta.url))

// Only a running daemon shows what `docker compose up` does, so the test is skipped without one.
// GitHub's ubuntu runners have one, so the `unit-tests` job in `.github/workflows/ci.yml` runs it.
const hasDockerDaemon = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0

// The worker's own image is too large to pull for one test, so the override swaps in the `redis`
// image the Compose file already runs, which has a shell, and asks it what the secret's path holds.
// Everything else, the secret declaration included, is `docker-compose.yml` as shipped.
function smallImage(): string {
  const image = /^ {2}redis:\n {4}image: (\S+)$/m.exec(read("docker-compose.yml"))?.[1]

  if (!image) throw new Error("docker-compose.yml has no redis image")

  return image
}

function read(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8").replaceAll("\r\n", "\n")
}

// Backs `docs/operations/UPGRADE.md` ("What The Script Does"): with no key file Compose mounts a
// directory it creates at the secret's path, and `loadAuditSigningKey` then refuses it with EISDIR
// (`apps/web/lib/auditChain/__tests__/signingKey.test.ts`).
test.skipIf(!hasDockerDaemon)(
  "docker compose up creates a directory at a missing key file's path and mounts it as the secret",
  { timeout: 180_000 },
  () => {
    const directory = mkdtempSync(join(tmpdir(), "remit-missing-key-"))
    const project = `remit-missing-key-${process.pid}`
    const compose = ["compose", "--project-directory", directory, "--project-name", project]
    // Left out so a developer's own settings cannot move the paths under test.
    const {
      REMIT_AUDIT_SIGNING_KEY_PATH: _keyPath,
      REMIT_DATA_DIR: _dataDirectory,
      ...environment
    } = process.env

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

    try {
      const result = spawnSync(
        "docker",
        [
          ...compose,
          "up",
          "--no-deps",
          "--no-build",
          "--abort-on-container-exit",
          "--exit-code-from",
          "worker",
          "worker"
        ],
        { encoding: "utf8", env: environment }
      )

      expect(result.status, result.stderr).toBe(0)
      expect(statSync(join(directory, "secrets", "audit-signing.key")).isDirectory()).toBe(true)
    } finally {
      spawnSync("docker", [...compose, "down", "--volumes"], { env: environment, stdio: "ignore" })
      rmSync(directory, { recursive: true, force: true })
    }
  }
)
