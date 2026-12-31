// @vitest-environment node

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, test } from "vitest"

import { type ComposeStack, findPublishedImages, startsRemit } from "./workflowImages"

const repoRoot = fileURLToPath(new URL("../../", import.meta.url))

// Bundled and copied into the image, but not an operator command: `docker-entrypoint.sh` runs the
// migrator before the web server. Listed rather than derived, because the list is the guard.
const PROCESS_BUNDLES = ["migrate"]

function read(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8").replaceAll("\r\n", "\n")
}

function packageScripts(path: string): Record<string, string> {
  return (JSON.parse(read(path)) as { scripts: Record<string, string> }).scripts
}

function scriptKeys(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(packageScripts("apps/web/package.json"))
      .filter(([key]) => key.startsWith("remit:"))
      .map(([key, command]) => [key.slice("remit:".length), command])
  )
}

function tsupEntries(configPath: string): Record<string, string> {
  const source = read(configPath)
  const block = /entry:\s*\{([^}]*)\}/.exec(source)?.[1] ?? ""

  return Object.fromEntries(
    [...block.matchAll(/"?([\w-]+)"?:\s*"([^"]+)"/g)].map((match) => [match[1], match[2]])
  )
}

function webTsupEntries(): Record<string, string> {
  return tsupEntries("apps/web/tsup.scripts.config.ts")
}

function workerTsupEntries(): Record<string, string> {
  return tsupEntries("apps/worker/tsup.config.ts")
}

function copiedBundles(pattern: RegExp): string[] {
  return [...read("Dockerfile").matchAll(pattern)].map((match) => match[1])
}

function copiedWebBundles(): string[] {
  return copiedBundles(
    /^COPY --from=builder \S+ \/app\/apps\/web\/scripts\/dist\/([\w-]+)\.js \.\/scripts\/dist\/\1\.js$/gm
  )
}

function copiedWorkerBundles(): string[] {
  return copiedBundles(
    /^COPY --from=builder \S+ \/app\/apps\/worker\/dist\/([\w-]+)\.js \.\/dist\/\1\.js$/gm
  )
}

// The `worker` stage is the last one in the Dockerfile, so its `ENTRYPOINT` is the last one.
function workerEntrypoint(): string {
  const entrypoints = [...read("Dockerfile").matchAll(/^ENTRYPOINT (\[.*\])$/gm)]
  const command = JSON.parse(entrypoints.at(-1)?.[1] ?? "[]") as string[]

  return command.join(" ")
}

// Where the image keeps the `remit:*` scripts: the runner stage's final `WORKDIR`. The `worker` stage
// moves on to its own package, so a command run in that container has to name this directory.
function operatorCommandDirectory(): string {
  const runner = read("Dockerfile")
    .split(/^(?=FROM )/m)
    .find((stage) => /^FROM \S+ AS runner$/m.test(stage))

  return [...(runner ?? "").matchAll(/^WORKDIR (\S+)$/gm)].at(-1)?.[1] ?? ""
}

// The text under each top-level key of docker-compose.yml, and under each of its services.
function composeTopLevel(): Record<string, string> {
  return Object.fromEntries(
    read("docker-compose.yml")
      .split(/^(?=[\w-]+:$)/m)
      .map((block) => [/^([\w-]+):$/m.exec(block)?.[1] ?? "", block])
  )
}

function composeServices(): Record<string, string> {
  return Object.fromEntries(
    (composeTopLevel().services ?? "")
      .split(/^(?= {2}[\w-]+:$)/m)
      .map((block) => [/^ {2}([\w-]+):$/m.exec(block)?.[1] ?? "", block])
  )
}

// The services docker-compose.yml builds from this repository, so the images Remit publishes.
function builtServices(): string[] {
  return Object.entries(composeServices())
    .filter(([, block]) => /^ {4}build:/m.test(block))
    .map(([name]) => name)
}

function composeStack(): ComposeStack {
  const services = Object.entries(composeServices()).filter(([name]) => name !== "")

  return {
    services: services.map(([name]) => name),
    built: builtServices(),
    dependencies: Object.fromEntries(
      services.map(([name, block]) => {
        const dependsOn = /^ {4}depends_on:\n((?: {6}.*\n)+)/m.exec(block)?.[1] ?? ""

        return [name, [...dependsOn.matchAll(/^ {6}(?:- )?([\w-]+):?$/gm)].map((match) => match[1])]
      })
    )
  }
}

function workflowPaths(): string[] {
  return readdirSync(join(repoRoot, ".github", "workflows")).map(
    (name) => `.github/workflows/${name}`
  )
}

function workflowWithSteps(...runs: string[]): string {
  return ["jobs:", "  e2e:", "    steps:", ...runs.map((run) => `      - run: ${run}`), ""].join(
    "\n"
  )
}

describe("operational command packaging", () => {
  test("each remit:* script runs the bundle named after it", () => {
    const wrong = Object.entries(scriptKeys())
      .filter(([name, command]) => command !== `node ./scripts/dist/${name}.js`)
      .map(([name]) => name)

    expect(wrong).toEqual([])
  })

  test("each tsup entry is scripts/<name>.ts and that file exists", () => {
    const wrong = Object.entries(webTsupEntries())
      .filter(
        ([name, file]) =>
          file !== `scripts/${name}.ts` || !existsSync(join(repoRoot, "apps", "web", file))
      )
      .map(([name]) => name)

    expect(wrong).toEqual([])
  })

  test("the tsup entries are the remit:* commands plus the process bundles", () => {
    const expected = [...Object.keys(scriptKeys()), ...PROCESS_BUNDLES].sort()

    expect(Object.keys(webTsupEntries()).sort()).toEqual(expected)
  })

  test("the runtime image copies exactly the bundles tsup builds", () => {
    expect(copiedWebBundles().sort()).toEqual(Object.keys(webTsupEntries()).sort())
  })
})

describe("worker packaging", () => {
  test("each worker tsup entry is <name>.ts and that file exists", () => {
    const wrong = Object.entries(workerTsupEntries())
      .filter(
        ([name, file]) =>
          file !== `${name}.ts` || !existsSync(join(repoRoot, "apps", "worker", file))
      )
      .map(([name]) => name)

    expect(wrong).toEqual([])
  })

  test("the worker image copies exactly the bundles the worker builds", () => {
    expect(copiedWorkerBundles().sort()).toEqual(Object.keys(workerTsupEntries()).sort())
  })

  // The worker bundle cannot resolve the web dependencies without its resolver preloaded, so the
  // image and `pnpm start:worker` have to start it the same way.
  test("the worker image runs the command pnpm start:worker runs", () => {
    expect(workerEntrypoint()).toBe(packageScripts("apps/worker/package.json").start)
  })
})

describe("workflow images", () => {
  test("a workflow that starts the stack first builds every image of Remit", () => {
    const stack = composeStack()
    const starting = workflowPaths().filter((path) => startsRemit(read(path), stack))
    const published = starting.flatMap((path) =>
      findPublishedImages(read(path), stack).map((image) => `${path}: ${image}`)
    )

    expect(stack.built).toEqual(["app", "worker"])
    expect(starting).toEqual([".github/workflows/e2e.yml", ".github/workflows/install.yml"])
    expect(published).toEqual([])
  })

  test.each([
    ["only the app is built", ["docker compose build app", "docker compose up -d"]],
    [
      "the build is wrapped with a backslash",
      ["|\n          docker compose build \\\n            app", "docker compose up -d"]
    ],
    [
      "the build is a folded block",
      [">-\n          docker compose build\n          app", "docker compose up -d"]
    ],
    [
      "the start is wrapped",
      ["docker compose build app", "|\n          docker compose \\\n            up -d"]
    ],
    ["the build comes after the start", ["docker compose up -d", "docker compose build"]],
    ["another service is built", ["docker compose build app redis", "docker compose up -d"]],
    [
      "the build is of another file",
      [
        "docker compose build app",
        "docker compose -f docker-compose.test.yml build",
        "docker compose up -d"
      ]
    ],
    [
      "the file is named with a path",
      ["docker compose build app", 'docker compose -f "./docker-compose.yml" up -d']
    ],
    [
      "the worker is only named in a comment",
      ["docker compose build app # worker", "docker compose up -d"]
    ]
  ])("the worker counts as published when %s", (_case, runs) => {
    expect(findPublishedImages(workflowWithSteps(...runs), composeStack())).toContain(
      "e2e: worker:latest"
    )
  })

  test.each([
    [
      "a pull follows the build",
      ["docker compose build", "docker compose pull", "docker compose up"]
    ],
    ["the start pulls", ["docker compose build", "docker compose up -d --pull always"]],
    ["the build has another tag", ["REMIT_IMAGE_TAG=ci docker compose build", "docker compose up"]],
    ["the installer may pull", ["docker compose build", "bash scripts/host/install.sh --yes"]]
  ])("both images count as published when %s", (_case, runs) => {
    expect(findPublishedImages(workflowWithSteps(...runs), composeStack())).toEqual([
      "e2e: app:latest",
      "e2e: worker:latest"
    ])
  })

  test("the app counts as published when only a service that depends on it is built and started", () => {
    const runs = ["docker compose build worker", "docker compose up -d worker"]

    expect(composeStack().dependencies.worker).toContain("app")
    expect(findPublishedImages(workflowWithSteps(...runs), composeStack())).toEqual([
      "e2e: app:latest"
    ])
  })

  test("a build in one job does not count for another", () => {
    const build = workflowWithSteps("docker compose build app worker")
    const start = "  start:\n    steps:\n      - run: docker compose up -d\n"

    expect(findPublishedImages(build + start, composeStack())).toEqual([
      "start: app:latest",
      "start: worker:latest"
    ])
  })

  test.each([
    ["both are built", ["docker compose build app worker", "docker compose up -d"]],
    ["every service is built", ["docker compose build", "docker compose up -d"]],
    ["the start builds", ["docker compose up -d --build"]],
    ["one command builds and starts", ["docker compose build && docker compose up -d"]],
    ["only a dependency starts", ["docker compose up -d database"]],
    [
      "the worker starts without its dependencies",
      ["docker compose build worker", "docker compose run --no-deps worker"]
    ],
    ["only the test services start", ["docker compose -f docker-compose.test.yml up -d --wait"]]
  ])("no image counts as published when %s", (_case, runs) => {
    expect(findPublishedImages(workflowWithSteps(...runs), composeStack())).toEqual([])
  })
})

const OPERATOR_COMMAND_FILES = [
  "scripts/host/upgrade.sh",
  ".github/workflows/install.yml",
  "docs/operations/BACKUP.md",
  "docs/operations/INSTALL.md",
  "docs/operations/RESTORE.md",
  "docs/operations/UPGRADE.md",
  "apps/web/scripts/README.md",
  ...readdirSync(join(repoRoot, "docs", "deploy")).map((name) => `docs/deploy/${name}`)
]

describe("audit signing key deployment", () => {
  // The web server must never hold the key that signs the audit log's checkpoints.
  test("only the worker holds the signing key secret and the variable that names it", () => {
    const holders = Object.entries(composeServices())
      .filter(([, block]) => /remit_audit_signing_key|REMIT_AUDIT_SIGNING_KEY_FILE/.test(block))
      .map(([name]) => name)

    expect(holders).toEqual(["worker"])
    expect(composeServices().worker).toMatch(
      /^ {6}REMIT_AUDIT_SIGNING_KEY_FILE: \/run\/secrets\/remit_audit_signing_key$/m
    )
    expect(composeServices().worker).toMatch(/^ {4}secrets:\n {6}- remit_audit_signing_key$/m)
    expect(composeTopLevel().secrets).toContain(
      "file: ${REMIT_AUDIT_SIGNING_KEY_PATH:-./secrets/audit-signing.key}"
    )
  })

  // The worker appends the anchor log; read-only, a compromised web server cannot rewrite it. Each
  // mounts the directory whole and none through the data directory, which both mount writable: a
  // mount below a writable mount can be replaced with a link by the container that writes it.
  test("worker mounts the anchor directory writable and app read-only, neither through the data directory", () => {
    const { app, worker } = composeServices()

    expect(worker).toMatch(/^ {6}- \$\{REMIT_AUDIT_DIR:-\.\/audit\}:\/app\/audit$/m)
    expect(app).toMatch(/^ {6}- \$\{REMIT_AUDIT_DIR:-\.\/audit\}:\/app\/audit:ro$/m)
    expect(worker).toMatch(/^ {6}REMIT_AUDIT_DIR: \/app\/audit$/m)
    expect(app).toMatch(/^ {6}REMIT_AUDIT_DIR: \/app\/audit$/m)
    expect(read("docker-compose.yml")).not.toMatch(
      /\$\{REMIT_DATA_DIR:-\.\/data\}\/|:\/app\/data\//
    )
  })

  // An instance upgrading onto the release that adds the secret has no key file yet, and the worker
  // refuses to start without one; Docker would create a missing audit directory owned by root, where
  // the worker cannot write.
  test("install.sh and upgrade.sh create a missing key and audit directory before they start the stack", () => {
    const helper = read("scripts/host/_create-audit-signing-key.sh")
    const unordered = ["scripts/host/install.sh", "scripts/host/upgrade.sh"].filter((path) => {
      const source = read(path)
      const creates = source.lastIndexOf("./scripts/host/_create-audit-signing-key.sh")
      const starts = source.lastIndexOf("docker compose up -d")

      return creates === -1 || starts === -1 || creates > starts
    })

    expect(unordered).toEqual([])
    expect(helper).toContain("REMIT_AUDIT_SIGNING_KEY_PATH")
    expect(helper).toContain("./secrets/audit-signing.key")
    expect(helper).toContain("REMIT_AUDIT_DIR")
    expect(helper).toContain('mkdir -p -- "$audit_path"')
    expect(helper).toContain('--volume "$audit_path:/run/remit-audit"')
  })

  // Only the worker holds the signing key, and backup, restore and the audit commands refuse
  // without it. Every line that runs one in a container must name the worker.
  test("host scripts and runbooks run the keyed commands in the worker", () => {
    const inApp = OPERATOR_COMMAND_FILES.flatMap((path) =>
      read(path)
        .split("\n")
        .filter(
          (line) =>
            /\bexec\b.*pnpm remit:(?:backup|restore|audit)\b/.test(line) &&
            !/\bexec(?: -T)? -w \S+ worker pnpm remit:/.test(line)
        )
        .map((line) => `${path}: ${line.trim()}`)
    )

    expect(inApp).toEqual([])
    expect(read("scripts/host/upgrade.sh")).toContain(
      `docker compose exec -T -w ${operatorCommandDirectory()} worker pnpm remit:backup --yes`
    )
  })

  // From any other directory pnpm answers `Command "remit:backup" not found`. The directory is read
  // on its own, not beside `pnpm remit:`, so the rotation recipe, which spans lines, is covered too.
  test("every worker command runs in the directory the image keeps the remit:* scripts in", () => {
    const paths = [
      ...OPERATOR_COMMAND_FILES,
      ".agents/rules/security.md",
      "apps/web/lib/auditChain/signingKey.ts",
      "apps/web/scripts/core/backup/executeBackup.ts"
    ]
    const directory = operatorCommandDirectory()
    const elsewhere = paths.flatMap((path) =>
      [...read(path).matchAll(/\b(?:exec|run)\b.*? -w (\S+)|\bcd (\/\S+) && pnpm remit:/g)]
        .filter((match) => (match[1] ?? match[2]) !== directory)
        .map((match) => `${path}: ${match[0]}`)
    )

    expect(directory).not.toBe("")
    expect(elsewhere).toEqual([])
    expect(read("docs/operations/UPGRADE.md")).toContain(`-w ${directory} --entrypoint pnpm`)
  })
})
