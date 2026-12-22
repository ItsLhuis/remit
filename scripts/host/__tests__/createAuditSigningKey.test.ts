import { spawnSync, type SpawnSyncReturns } from "node:child_process"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach, describe, expect, test, vi } from "vitest"

// Each case runs the real script through `bash` and the real `docker compose config`; on Windows
// every one of those is another MSYS process, which under a parallel suite outlasts the default
// five-second budget on process creation alone, as `install.test.ts` measured.
vi.setConfig({ testTimeout: 20_000 })

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url))

// The start of the one-off container that hands the key to the image's user; the key's host path
// follows it.
const KEY_OWNER_COMMAND =
  "compose run --rm --no-deps --pull missing --user root --entrypoint sh --volume "

// The path Compose mounts is the one under test, so `compose config` goes to the real Docker CLI,
// which resolves it without a daemon.
const realDocker = spawnSync("bash", ["-c", "command -v docker"], {
  encoding: "utf8"
}).stdout.trim()

type Checkout = {
  directory: string
  binDirectory: string
  commandLog: string
}

const checkouts: string[] = []

// A `docker` that records every invocation, hands `compose config` to the real CLI and answers the
// rest as a host that runs them would. `STUB_FAIL_PREFIX` names invocations that exit non-zero.
// `compose run` runs the root container's script with the anchor log's container path pointed at
// the host audit directory, read from the environment so that no path is parsed as script text, and
// `chown` and `chmod` as no-ops, so the helper sees the exit status that script returns in a real
// container.
function makeCheckout(): Checkout {
  const directory = mkdtempSync(join(tmpdir(), "remit-audit-key-"))
  const binDirectory = join(directory, "stub-bin")
  const commandLog = join(directory, "docker-commands.log")

  cpSync(join(repoRoot, "scripts", "host"), join(directory, "scripts", "host"), { recursive: true })
  cpSync(join(repoRoot, "docker-compose.yml"), join(directory, "docker-compose.yml"))
  mkdirSync(binDirectory)

  writeFileSync(
    join(binDirectory, "docker"),
    [
      "#!/usr/bin/env bash",
      `printf "%s\\n" "$*" >> "${toPosixPath(commandLog)}"`,
      'if [ -n "${STUB_FAIL_PREFIX:-}" ] && [[ "$*" == "$STUB_FAIL_PREFIX"* ]]; then exit 3; fi',
      `if [ "$1 $2" = "compose config" ]; then exec "${realDocker}" "$@"; fi`,
      'if [ "$1 $2" = "compose run" ]; then',
      '  for argument in "$@"; do',
      '    case "$argument" in *:/run/remit-audit) audit=${argument%:/run/remit-audit} ;; esac',
      "  done",
      "  target=/run/remit-audit/anchors.jsonl",
      "  script=${@: -1}",
      `  script=\${script//"$target"/'"$STUB_AUDIT_DIRECTORY/anchors.jsonl"'}`,
      '  STUB_AUDIT_DIRECTORY=$audit exec bash -c "chown() { :; }; chmod() { :; }; $script"',
      "fi",
      "exit 0",
      ""
    ].join("\n"),
    { mode: 0o755 }
  )

  checkouts.push(directory)

  return { directory, binDirectory, commandLog }
}

// mawk and gawk read `\]` inside a bracket expression as an escaped bracket; POSIX and BusyBox awk,
// the one Alpine hosts run, read a backslash, so the helper's Compose parsing is also run under
// BusyBox wherever it is installed.
const busybox = spawnSync("bash", ["-c", "command -v busybox"], { encoding: "utf8" }).stdout.trim()

function useBusyboxAwk(checkout: Checkout): void {
  writeFileSync(
    join(checkout.binDirectory, "awk"),
    ["#!/usr/bin/env bash", `exec "${busybox}" awk "$@"`, ""].join("\n"),
    { mode: 0o755 }
  )
}

function toPosixPath(path: string): string {
  return path.replace(/\\/g, "/")
}

function runScript(
  checkout: Checkout,
  environment: Record<string, string> = {}
): SpawnSyncReturns<string> {
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH"
  // Left out rather than emptied: Compose prefers a variable the shell sets, even to nothing, over
  // the one in .env, which several cases here write.
  const {
    REMIT_AUDIT_DIR: _auditDirectory,
    REMIT_AUDIT_SIGNING_KEY_PATH: _keyPath,
    REMIT_DATA_DIR: _dataDirectory,
    ...inherited
  } = process.env

  return spawnSync("bash", ["scripts/host/_create-audit-signing-key.sh"], {
    cwd: checkout.directory,
    encoding: "utf8",
    input: "",
    env: {
      ...inherited,
      [pathKey]: `${checkout.binDirectory}${delimiter}${process.env[pathKey] ?? ""}`,
      ...environment
    }
  })
}

function defaultKeyPath(checkout: Checkout): string {
  return join(checkout.directory, "secrets", "audit-signing.key")
}

function readOwnerCommands(checkout: Checkout): string[] {
  if (!existsSync(checkout.commandLog)) return []

  return readFileSync(checkout.commandLog, "utf8")
    .split("\n")
    .filter((command) => command.startsWith(KEY_OWNER_COMMAND))
}

afterEach(() => {
  for (const directory of checkouts.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe("_create-audit-signing-key.sh", () => {
  test("creates the key where Compose resolves REMIT_AUDIT_SIGNING_KEY_PATH from .env", () => {
    const checkout = makeCheckout()

    writeFileSync(
      join(checkout.directory, ".env"),
      [
        "KEY_DIRECTORY=./keys\r",
        'export REMIT_AUDIT_SIGNING_KEY_PATH="${KEY_DIRECTORY}/signing.key" # the worker\'s key\r',
        ""
      ].join("\n")
    )

    const result = runScript(checkout)
    const seed = readFileSync(join(checkout.directory, "keys", "signing.key"), "utf8").trim()

    expect(result.status, result.stderr).toBe(0)
    expect(Buffer.from(seed, "base64")).toHaveLength(32)
    expect(existsSync(defaultKeyPath(checkout))).toBe(false)
    expect(readOwnerCommands(checkout)).toHaveLength(1)
  })

  // Docker Desktop creates a directory at a missing secret's path when `docker compose up` runs, and
  // a directory mounted as the secret is no key the worker can read.
  test("refuses a directory at the key path, naming it, and starts no container", () => {
    const checkout = makeCheckout()

    mkdirSync(defaultKeyPath(checkout), { recursive: true })

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("secrets")
    expect(result.stderr).toContain("is not a regular file")
    expect(result.stderr).toContain("rmdir")
    expect(readOwnerCommands(checkout)).toEqual([])
  })

  test("hands an existing key to the image's user again without changing its content", () => {
    const checkout = makeCheckout()

    mkdirSync(join(checkout.directory, "secrets"))
    writeFileSync(defaultKeyPath(checkout), "the existing key\n")

    const result = runScript(checkout)
    const [ownerCommand] = readOwnerCommands(checkout)

    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(defaultKeyPath(checkout), "utf8")).toBe("the existing key\n")
    expect(ownerCommand).toContain("audit-signing.key:/run/remit-audit-signing-key app -c ")
    expect(ownerCommand).toMatch(
      /chown nextjs:nodejs \/run\/remit-audit-signing-key && chmod 600 \/run\/remit-audit-signing-key$/
    )
  })

  // Docker would create a missing bind source owned by root, where the worker could not write the
  // anchor log. The directory is mounted into the owner container as itself, never through the data
  // directory, which both services mount writable.
  test("creates the audit directory where Compose resolves REMIT_AUDIT_DIR and gives it to the image's user", () => {
    const checkout = makeCheckout()

    writeFileSync(join(checkout.directory, ".env"), "REMIT_AUDIT_DIR=./anchors\n")

    const result = runScript(checkout)
    const [ownerCommand] = readOwnerCommands(checkout)

    expect(result.status, result.stderr).toBe(0)
    expect(statSync(join(checkout.directory, "anchors")).isDirectory()).toBe(true)
    expect(existsSync(join(checkout.directory, "audit"))).toBe(false)
    expect(ownerCommand).toMatch(/[\/\\]anchors:\/run\/remit-audit --volume /)
    expect(ownerCommand).not.toContain("/run/remit-data")
    expect(ownerCommand).toContain(
      "-c { [ ! -L /run/remit-audit/anchors.jsonl ] || exit 90; } && " +
        "{ [ ! -e /run/remit-audit/anchors.jsonl ] || [ -f /run/remit-audit/anchors.jsonl ] || exit 91; } && " +
        "chown nextjs:nodejs /run/remit-audit && chmod 700 /run/remit-audit && " +
        "{ [ ! -e /run/remit-audit/anchors.jsonl ] || " +
        "chown -h nextjs:nodejs /run/remit-audit/anchors.jsonl; } && "
    )
  })

  test("keeps an existing anchor log's content when it hands the directory over", () => {
    const checkout = makeCheckout()
    const audit = join(checkout.directory, "audit")

    mkdirSync(audit)
    writeFileSync(join(audit, "anchors.jsonl"), "the first line\n")

    const result = runScript(checkout)

    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(join(audit, "anchors.jsonl"), "utf8")).toBe("the first line\n")
    expect(readOwnerCommands(checkout)).toHaveLength(1)
  })

  // A link at the audit directory was made on the host, and the helper names it rather than run its
  // root container over it. Junctions, because Windows makes other directory links only for an
  // administrator; Git Bash reports a junction as a link, and elsewhere the type is ignored.
  test.each([
    [
      "a link at the audit directory",
      (audit: string, elsewhere: string) => symlinkSync(elsewhere, audit, "junction"),
      "audit is a symbolic link"
    ],
    [
      "a file at the audit directory",
      (audit: string) => writeFileSync(audit, ""),
      "audit exists but is not a directory"
    ]
  ])("refuses %s, starts no container and writes no key", (_what, plant, message) => {
    const checkout = makeCheckout()
    const elsewhere = join(checkout.directory, "elsewhere")

    mkdirSync(elsewhere)
    plant(join(checkout.directory, "audit"), elsewhere)

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(message)
    expect(readOwnerCommands(checkout)).toEqual([])
    expect(existsSync(defaultKeyPath(checkout))).toBe(false)
  })

  // Anything that writes the audit directory, the worker among them, can plant a link at the anchor
  // log, and the host account may not see inside a directory the image's user owns, so the root
  // container checks it before it changes an owner, and the helper names it from the exit status.
  test.each([
    [
      "a link at the anchor log",
      (audit: string, elsewhere: string) => {
        mkdirSync(audit)
        symlinkSync(elsewhere, join(audit, "anchors.jsonl"), "junction")
      },
      "anchors.jsonl is a symbolic link"
    ],
    [
      "a directory at the anchor log",
      (audit: string) => mkdirSync(join(audit, "anchors.jsonl"), { recursive: true }),
      "anchors.jsonl exists but is not a regular file"
    ]
  ])(
    "refuses %s from the root container, naming it, and keeps no new key",
    (_what, plant, message) => {
      const checkout = makeCheckout()
      const elsewhere = join(checkout.directory, "elsewhere")

      mkdirSync(elsewhere)
      plant(join(checkout.directory, "audit"), elsewhere)

      const result = runScript(checkout)

      expect(result.status).toBe(1)
      expect(result.stderr).toContain(message)
      expect(readOwnerCommands(checkout)).toHaveLength(1)
      expect(existsSync(defaultKeyPath(checkout))).toBe(false)
    }
  )

  test("refuses a link at the anchor log while it hands over an existing key, keeping its content", () => {
    const checkout = makeCheckout()
    const audit = join(checkout.directory, "audit")
    const elsewhere = join(checkout.directory, "elsewhere")

    mkdirSync(join(checkout.directory, "secrets"))
    writeFileSync(defaultKeyPath(checkout), "the existing key\n")
    mkdirSync(audit)
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, join(audit, "anchors.jsonl"), "junction")

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("anchors.jsonl is a symbolic link")
    expect(readFileSync(defaultKeyPath(checkout), "utf8")).toBe("the existing key\n")
  })

  // An earlier run leaves the audit directory mode 700 and owned by the image's user, which the
  // account running the next upgrade cannot enter; mode 000 stands in for that owner. Root enters
  // any directory, and Windows does not apply the mode.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "hands over an audit directory the running account cannot enter",
    () => {
      const checkout = makeCheckout()
      const audit = join(checkout.directory, "audit")

      mkdirSync(audit)
      chmodSync(audit, 0o000)

      try {
        const result = runScript(checkout)

        expect(result.status, result.stderr).toBe(0)
        expect(readOwnerCommands(checkout)).toHaveLength(1)
      } finally {
        chmodSync(audit, 0o700)
      }
    }
  )

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names a directory it cannot enter to resolve a path, and writes nothing",
    () => {
      const checkout = makeCheckout()
      const locked = join(checkout.directory, "locked")

      mkdirSync(locked)
      chmodSync(locked, 0o000)
      writeFileSync(join(checkout.directory, ".env"), "REMIT_DATA_DIR=./locked/data\n")

      try {
        const result = runScript(checkout)

        expect(result.status).toBe(1)
        expect(result.stderr).toContain(`this account cannot enter ${locked}`)
        expect(existsSync(join(checkout.directory, "secrets"))).toBe(false)
        expect(readOwnerCommands(checkout)).toEqual([])
      } finally {
        chmodSync(locked, 0o700)
      }
    }
  )

  // A directory a container mounts writable could have the other replaced with a link inside it,
  // and `app` mounts the audit directory, so the key cannot live there either.
  test.each([
    ["inside the data directory", "REMIT_AUDIT_DIR=./data/audit\n", "inside the data directory"],
    [
      "that holds the data directory",
      "REMIT_AUDIT_DIR=./state\nREMIT_DATA_DIR=./state/data\n",
      "is inside the audit directory"
    ],
    [
      "that holds the signing key",
      "REMIT_AUDIT_SIGNING_KEY_PATH=./audit/audit-signing.key\n",
      "is inside the audit directory"
    ],
    [
      "inside the signing key's directory",
      "REMIT_AUDIT_DIR=./secrets/audit\n",
      "inside the signing key's directory"
    ]
  ])("refuses an audit directory %s and writes nothing", (_where, envFile, message) => {
    const checkout = makeCheckout()

    writeFileSync(join(checkout.directory, ".env"), envFile)

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(message)
    expect(existsSync(join(checkout.directory, "audit"))).toBe(false)
    expect(existsSync(join(checkout.directory, "data"))).toBe(false)
    expect(existsSync(join(checkout.directory, "state"))).toBe(false)
    expect(existsSync(join(checkout.directory, "secrets"))).toBe(false)
    expect(readOwnerCommands(checkout)).toEqual([])
  })

  test("refuses a configuration that gives the worker no host audit directory", () => {
    const checkout = makeCheckout()

    writeFileSync(
      join(checkout.directory, "docker-compose.override.yml"),
      "services:\n  worker:\n    volumes: !reset []\n"
    )

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("set REMIT_AUDIT_DIR to a host path")
    expect(readOwnerCommands(checkout)).toEqual([])
  })

  // Without the data directory's host path nothing can be checked to lie outside it.
  test("refuses a configuration that gives app no host data directory", () => {
    const checkout = makeCheckout()

    writeFileSync(
      join(checkout.directory, "docker-compose.override.yml"),
      "services:\n  app:\n    volumes: !reset []\n"
    )

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("set REMIT_DATA_DIR to a host path")
    expect(readOwnerCommands(checkout)).toEqual([])
  })

  test("reads the paths Compose mounts under BusyBox awk", (context) => {
    context.skip(busybox === "", "busybox is not installed on this host")

    const checkout = makeCheckout()

    useBusyboxAwk(checkout)

    const result = runScript(checkout)
    const [ownerCommand] = readOwnerCommands(checkout)

    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(defaultKeyPath(checkout))).toBe(true)
    expect(ownerCommand).toMatch(/[\/\\]audit:\/run\/remit-audit --volume /)
  })

  // A closing brace the parser misses carries `app` on into the services after it, and the worker's
  // data mount would then pass for the app's.
  test("refuses a configuration that gives app no host data directory under BusyBox awk", (context) => {
    context.skip(busybox === "", "busybox is not installed on this host")

    const checkout = makeCheckout()

    useBusyboxAwk(checkout)
    writeFileSync(
      join(checkout.directory, "docker-compose.override.yml"),
      "services:\n  app:\n    volumes: !reset []\n"
    )

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("set REMIT_DATA_DIR to a host path")
    expect(readOwnerCommands(checkout)).toEqual([])
  })

  test("leaves an existing key in place when the image cannot take it over", () => {
    const checkout = makeCheckout()

    mkdirSync(join(checkout.directory, "secrets"))
    writeFileSync(defaultKeyPath(checkout), "the existing key\n")

    const result = runScript(checkout, { STUB_FAIL_PREFIX: KEY_OWNER_COMMAND })

    expect(result.status).toBe(1)
    expect(readFileSync(defaultKeyPath(checkout), "utf8")).toBe("the existing key\n")
  })

  // The app service mounts the data directory, so a key inside it would reach the web server.
  test.each([
    ["under the default data directory", "REMIT_AUDIT_SIGNING_KEY_PATH=./data/audit-signing.key\n"],
    [
      "under a data directory from .env, spelled another way",
      "REMIT_DATA_DIR=./state/ # instance data\nREMIT_AUDIT_SIGNING_KEY_PATH=./state/../state/keys/audit.key\n"
    ]
  ])("refuses a key path %s and writes nothing", (_where, envFile) => {
    const checkout = makeCheckout()

    writeFileSync(join(checkout.directory, ".env"), envFile)

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("inside the data directory")
    expect(existsSync(join(checkout.directory, "data"))).toBe(false)
    expect(existsSync(join(checkout.directory, "state"))).toBe(false)
    expect(readOwnerCommands(checkout)).toEqual([])
  })

  // Compose writes `&` as a `\u0026` escape in its JSON, which the helper does not decode, so
  // it must refuse the path rather than create the key somewhere Compose does not mount.
  test("refuses a key path whose JSON form it cannot decode, and writes nothing", () => {
    const checkout = makeCheckout()

    writeFileSync(join(checkout.directory, ".env"), "REMIT_AUDIT_SIGNING_KEY_PATH=./keys/a&b.key\n")

    const result = runScript(checkout)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("Could not read the path")
    expect(existsSync(join(checkout.directory, "keys"))).toBe(false)
    expect(readOwnerCommands(checkout)).toEqual([])
  })

  test("refuses to guess the key path when Compose cannot read the configuration", () => {
    const checkout = makeCheckout()

    const result = runScript(checkout, { STUB_FAIL_PREFIX: "compose config" })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("docker compose config")
    expect(existsSync(join(checkout.directory, "secrets"))).toBe(false)
  })
})
