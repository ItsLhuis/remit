import { spawnSync, type SpawnSyncReturns } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach, describe, expect, test, vi } from "vitest"

// Every case runs the real `upgrade.sh` through `bash`, and the full runs also start both helper
// scripts it calls; on Windows each of those is another MSYS process, which under a parallel suite
// outlasts the default five-second budget on process creation alone, as `install.test.ts` measured.
vi.setConfig({ testTimeout: 20_000 })

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))

const BACKUP_COMMAND = "compose exec -T -w /app/apps/web worker pnpm remit:backup --yes"
const PULL_COMMAND = "compose pull"
const RESTART_COMMAND = "compose up -d"
const HEALTH_COMMAND = "compose ps -q app"
// The start of the one-off container that hands the audit signing key to the image's user; the
// key's host path follows it.
const KEY_OWNER_COMMAND =
  "compose run --rm --no-deps --pull missing --user root --entrypoint sh --volume "

// The key script asks Compose where the secret's file is, so `compose config` goes to the real
// Docker CLI, which resolves it without a daemon.
const realDocker = spawnSync("bash", ["-c", "command -v docker"], {
  encoding: "utf8"
}).stdout.trim()

const PREVIOUS_ARCHIVE = "/app/data/backups/remit-previous.remitbak"
const NEW_ARCHIVE = "/app/data/backups/remit-new.remitbak"

type Checkout = {
  directory: string
  binDirectory: string
  commandLog: string
}

const checkouts: string[] = []

// A `docker` that records every invocation and answers each one the script makes the way a healthy
// host with a running stack would. The backup command appends a new archive to the archive list the
// in-container `ls` reads, which is what lets the script tell a fresh snapshot from an older one.
// `compose config` goes to the real CLI. `STUB_FAIL` names one invocation that exits non-zero
// instead.
function makeCheckout(): Checkout {
  const directory = mkdtempSync(join(tmpdir(), "remit-upgrade-"))
  const binDirectory = join(directory, "stub-bin")
  const commandLog = join(directory, "docker-commands.log")
  const archiveList = join(directory, "archives.txt")

  cpSync(join(repoRoot, "scripts", "host"), join(directory, "scripts", "host"), { recursive: true })
  cpSync(join(repoRoot, "docker-compose.yml"), join(directory, "docker-compose.yml"))
  mkdirSync(binDirectory)

  writeFileSync(archiveList, `${PREVIOUS_ARCHIVE}\n`)
  writeFileSync(
    join(binDirectory, "docker"),
    [
      "#!/usr/bin/env bash",
      `log="${toPosixPath(commandLog)}"`,
      `archives="${toPosixPath(archiveList)}"`,
      'printf "%s\\n" "$*" >> "$log"',
      'if [ -n "${STUB_FAIL:-}" ] && [ "$*" = "$STUB_FAIL" ]; then exit 3; fi',
      'if [ -n "${STUB_FAIL_PREFIX:-}" ] && [[ "$*" == "$STUB_FAIL_PREFIX"* ]]; then exit 3; fi',
      `if [ "$1 $2" = "compose config" ]; then exec "${realDocker}" "$@"; fi`,
      'case "$*" in',
      '  "--version") echo "Docker version 27.3.1, build ce12230" ;;',
      '  "compose version") echo "Docker Compose version v2.29.7" ;;',
      '  "compose ps --services --status running app") printf "%s\\n" "${STUB_RUNNING_SERVICES-app}" ;;',
      '  "compose exec -T app sh -lc "*) tail -n 1 "$archives" ;;',
      `  "${BACKUP_COMMAND}") echo "${NEW_ARCHIVE}" >> "$archives" ;;`,
      `  "${HEALTH_COMMAND}") echo "0123456789ab" ;;`,
      '  "inspect "*) echo "healthy|running" ;;',
      "esac",
      "exit 0",
      ""
    ].join("\n"),
    { mode: 0o755 }
  )

  checkouts.push(directory)

  return { directory, binDirectory, commandLog }
}

function toPosixPath(path: string): string {
  return path.replace(/\\/g, "/")
}

function runUpgrade(
  checkout: Checkout,
  args: string[],
  environment: Record<string, string> = {}
): SpawnSyncReturns<string> {
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH"
  // Left out rather than emptied: Compose prefers a variable the shell sets, even to nothing, over
  // the one in .env, which one case here writes.
  const {
    REMIT_AUDIT_DIR: _auditDirectory,
    REMIT_AUDIT_SIGNING_KEY_PATH: _keyPath,
    REMIT_DATA_DIR: _dataDirectory,
    ...inherited
  } = process.env

  return spawnSync("bash", ["scripts/host/upgrade.sh", ...args], {
    cwd: checkout.directory,
    encoding: "utf8",
    input: "",
    env: {
      ...inherited,
      [pathKey]: `${checkout.binDirectory}${delimiter}${process.env[pathKey] ?? ""}`,
      REMIT_ALLOW_UPGRADE_WITHOUT_BACKUP: "",
      ...environment
    }
  })
}

function keyPath(checkout: Checkout): string {
  return join(checkout.directory, "secrets", "audit-signing.key")
}

function readCommands(checkout: Checkout): string[] {
  if (!existsSync(checkout.commandLog)) return []

  return readFileSync(checkout.commandLog, "utf8").split("\n").filter(Boolean)
}

// Only the steps that change the instance, in the order they ran.
function readUpgradeSteps(checkout: Checkout): string[] {
  const steps = [BACKUP_COMMAND, PULL_COMMAND, RESTART_COMMAND, HEALTH_COMMAND]

  return readCommands(checkout).filter((command) => steps.includes(command))
}

afterEach(() => {
  for (const directory of checkouts.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe("upgrade.sh interface", () => {
  test("prints its usage and exits 0 for --help", () => {
    const result = runUpgrade(makeCheckout(), ["--help"])

    expect(result.status).toBe(0)
    expect(result.stdout).toContain("Usage: bash scripts/host/upgrade.sh")
  })

  test("refuses an unknown option with the usage exit code and runs nothing", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, ["--force"])

    expect(result.status).toBe(2)
    expect(result.stderr).toContain("unknown option: --force")
    expect(readCommands(checkout)).toEqual([])
  })

  test("refuses to skip the backup unless the environment opts in as well", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, ["--skip-backup"])

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("refusing --skip-backup")
    expect(readCommands(checkout)).toEqual([])
  })
})

describe("upgrade.sh dry run", () => {
  test("prints the backup, pull, key, restart and health steps in order and runs none of them", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, ["--dry-run"])

    const plan = [
      `dry run: docker ${BACKUP_COMMAND}`,
      `dry run: docker ${PULL_COMMAND}`,
      "dry run: generate the audit signing key at",
      `dry run: docker ${KEY_OWNER_COMMAND}`,
      `dry run: docker ${RESTART_COMMAND}`,
      "dry run: ./scripts/host/_wait-for-health.sh"
    ].map((line) => result.stdout.indexOf(line))

    expect(result.status).toBe(0)
    expect(plan.every((position) => position >= 0)).toBe(true)
    expect(plan).toEqual(plan.toSorted((left, right) => left - right))
    expect(readCommands(checkout)).toEqual([])
    expect(existsSync(keyPath(checkout))).toBe(false)
  })
})

describe("upgrade.sh run", () => {
  // `up -d` is the step that migrates: it recreates `app`, whose docker-entrypoint.sh applies pending
  // migrations before the server starts. So "backup before pull, pull before migrate" is this order.
  test("backs up before pulling and pulls before restarting, then waits for health", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, [])

    expect(result.status).toBe(0)
    expect(readUpgradeSteps(checkout)).toEqual([
      BACKUP_COMMAND,
      PULL_COMMAND,
      RESTART_COMMAND,
      HEALTH_COMMAND
    ])
    expect(result.stdout).toContain(`backup snapshot: ${NEW_ARCHIVE}`)
  })

  test("upgrades without a backup only when both opt-ins are given", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, ["--skip-backup"], {
      REMIT_ALLOW_UPGRADE_WITHOUT_BACKUP: "1"
    })

    expect(result.status).toBe(0)
    expect(readUpgradeSteps(checkout)).toEqual([PULL_COMMAND, RESTART_COMMAND, HEALTH_COMMAND])
  })

  test("stops before pulling any image when the backup fails, and says nothing changed", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, [], { STUB_FAIL: BACKUP_COMMAND })

    expect(result.status).toBe(3)
    expect(readUpgradeSteps(checkout)).toEqual([BACKUP_COMMAND])
    expect(result.stderr).toContain("nothing was changed")
    expect(result.stderr).not.toContain("rollback guidance")
  })

  test("stops before restarting when the pull fails and names the new backup to restore", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, [], { STUB_FAIL: PULL_COMMAND })

    expect(result.status).toBe(3)
    expect(readUpgradeSteps(checkout)).toEqual([BACKUP_COMMAND, PULL_COMMAND])
    expect(result.stderr).toContain(`pnpm remit:restore "${NEW_ARCHIVE}"`)
  })

  test("refuses to upgrade a stack whose app service is not running", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, [], { STUB_RUNNING_SERVICES: "" })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("app service is not running")
    expect(readUpgradeSteps(checkout)).toEqual([])
  })

  test("upgrades its own checkout, not the repository it is run from", () => {
    const checkout = makeCheckout()
    const elsewhere = mkdtempSync(join(tmpdir(), "remit-elsewhere-"))
    checkouts.push(elsewhere)
    spawnSync("git", ["init", "-q"], { cwd: elsewhere })
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH"

    const result = spawnSync("bash", [join(checkout.directory, "scripts", "host", "upgrade.sh")], {
      cwd: elsewhere,
      encoding: "utf8",
      input: "",
      env: {
        ...process.env,
        [pathKey]: `${checkout.binDirectory}${delimiter}${process.env[pathKey] ?? ""}`
      }
    })

    const projectRoot = /project root: (.*)/.exec(result.stdout)?.[1] ?? ""

    expect(result.status, result.stderr).toBe(0)
    expect(projectRoot).toContain(basename(checkout.directory))
    expect(projectRoot).not.toContain(basename(elsewhere))
  })
})

// The worker refuses to start without a readable key, so an upgrade repairs what install.sh made: a
// missing key or audit directory is created, and an existing key is given back to the worker's user,
// before `up -d` recreates the worker.
describe("upgrade.sh audit signing key", () => {
  test("creates a missing key and the audit directory after the pull and before the restart, in the format the worker reads", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, [])
    const seed = readFileSync(keyPath(checkout), "utf8").trim()
    const commands = readCommands(checkout)
    const handOver = commands.findIndex((command) => command.startsWith(KEY_OWNER_COMMAND))

    expect(result.status, result.stderr).toBe(0)
    expect(Buffer.from(seed, "base64")).toHaveLength(32)
    expect(Buffer.from(seed, "base64").toString("base64")).toBe(seed)
    expect(statSync(join(checkout.directory, "audit")).isDirectory()).toBe(true)
    expect(commands[handOver]).toMatch(
      / app -c .* && chown nextjs:nodejs \/run\/remit-audit && .* && chown nextjs:nodejs \/run\/remit-audit-signing-key && chmod 600 \/run\/remit-audit-signing-key$/
    )
    expect(handOver).toBeGreaterThan(commands.indexOf(PULL_COMMAND))
    expect(handOver).toBeLessThan(commands.indexOf(RESTART_COMMAND))
  })

  test("never replaces an existing key, and hands it to the image's user before the restart", () => {
    const checkout = makeCheckout()

    mkdirSync(join(checkout.directory, "secrets"))
    writeFileSync(keyPath(checkout), "the existing key\n")

    const result = runUpgrade(checkout, [])
    const commands = readCommands(checkout)
    const handOver = commands.findIndex((command) => command.startsWith(KEY_OWNER_COMMAND))

    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(keyPath(checkout), "utf8")).toBe("the existing key\n")
    expect(handOver).toBeGreaterThan(commands.indexOf(PULL_COMMAND))
    expect(handOver).toBeLessThan(commands.indexOf(RESTART_COMMAND))
  })

  test("creates the key at REMIT_AUDIT_SIGNING_KEY_PATH from .env", () => {
    const checkout = makeCheckout()

    writeFileSync(
      join(checkout.directory, ".env"),
      "REMIT_AUDIT_SIGNING_KEY_PATH=./keys/signing.key\n"
    )

    const result = runUpgrade(checkout, [])

    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(checkout.directory, "keys", "signing.key"))).toBe(true)
    expect(existsSync(keyPath(checkout))).toBe(false)
  })

  test("removes a key the image could not hand to its user, and stops before restarting", () => {
    const checkout = makeCheckout()

    const result = runUpgrade(checkout, [], { STUB_FAIL_PREFIX: KEY_OWNER_COMMAND })

    expect(result.status).toBe(1)
    expect(existsSync(keyPath(checkout))).toBe(false)
    expect(readUpgradeSteps(checkout)).toEqual([BACKUP_COMMAND, PULL_COMMAND])
  })
})
