import { spawn } from "node:child_process"
import { access, chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { type TransactionSql } from "postgres"

import { afterEach, beforeEach, expect, test } from "vitest"

import { writeAuditEntry } from "@/lib/audit"

import { anchorLogPath, readAnchorLogText } from "@/lib/auditChain/anchorLog"
import { loadAuditSigningKey } from "@/lib/auditChain/signingKey"
import { storage } from "@/lib/storage/s3"

import {
  takeDueAuditCheckpoint,
  takeForcedAuditCheckpoint
} from "@/features/auditChain/checkpointWrites"
import { verifyAuditChain } from "@/features/auditChain/queries"
import { runAuditSealingPass } from "@/features/auditChain/systemWrites"

import { client, database } from "@/tests/integration/database"

const databaseUrl = "postgresql://remit_test:remit_test@localhost:5433/remit_test"
const encryptionKey = Buffer.from("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "base64")
const originalPath = process.env.PATH
const tempRoots: string[] = []

type RestoreRun = { exitCode: number; output: string }

// What the test saw the sealer do while the restore ran: each sealing pass and due checkpoint it
// started after `pg_restore` began and before it ended, which the restore's lock must find busy.
type SealerAttempt = { pass: string; checkpoint: string }

beforeEach(async () => {
  for (const role of ["public", "documents"] as const) {
    await storage.ensureBucket(role)

    for await (const object of storage.listObjects(role))
      await storage.deleteObject(role, object.key)
  }
})

afterEach(async () => {
  process.env.PATH = originalPath

  await Promise.all(
    tempRoots.splice(0).map((tempRoot) => rm(tempRoot, { recursive: true, force: true }))
  )
})

test("restores an archive taken before newer checkpoints, appending only a fork line verify reports as explained, while the sealer stays busy", async () => {
  const fixture = await makeFixture()
  const signer = await loadAuditSigningKey()

  await writeEntries(3)
  await seal()

  const backup = await takeBackup(fixture, "before-newer-checkpoints.remitbak")

  await writeEntries(2)
  await seal()
  await takeForcedAuditCheckpoint(signer, { logPath: fixture.logPath })
  await writeEntries(1)
  await seal()
  await takeForcedAuditCheckpoint(signer, { logPath: fixture.logPath })

  const before = (await readAnchorLogText(fixture.logPath)) ?? ""
  const { run, attempts } = await restoreWhileSealing(fixture, backup.archivePath)

  const after = (await readAnchorLogText(fixture.logPath)) ?? ""
  const appended = after.slice(before.length).trim().split("\n")
  const fork = JSON.parse(appended[0] ?? "{}") as { kind?: string; body?: unknown }
  const verification = await verifyAuditChain({
    since: false,
    loadAnchors: async () => [{ kind: "log", name: fixture.logPath, text: after }]
  })
  const [completed] = await client<{ metadata: Record<string, unknown> }[]>`
    SELECT metadata FROM audit_logs WHERE event = 'instance.restore.completed'
  `
  const restoredEntries = await client<{ count: string }[]>`
    SELECT count(*)::text AS count FROM audit_logs WHERE event = 'audit.chain.restored'
  `

  expect(run.exitCode, run.output).toBe(0)
  expect(before.split("\n").filter(Boolean)).toHaveLength(3)
  expect(after.startsWith(before)).toBe(true)
  expect(appended).toHaveLength(1)
  expect(fork).toMatchObject({
    kind: "fork",
    body: {
      restored: { seal_no: "0" },
      superseded: { seal_no: "2" },
      epoch: "1",
      seal_no: "1"
    }
  })
  expect(verification.outcome).toBe("verified")
  expect(verification.findings.map((finding) => [finding.code, finding.count])).toEqual([
    ["anchor_forked", 2]
  ])
  expect(completed?.metadata).toMatchObject({
    restoredCheckpoint: { sealNo: "0" },
    supersededCheckpoint: { sealNo: "2" },
    epoch: 1,
    sealNo: "1"
  })
  expect(restoredEntries[0]?.count).toBe("1")
  expect(attempts.length).toBeGreaterThan(0)
  expect(new Set(attempts.map((attempt) => `${attempt.pass} ${attempt.checkpoint}`))).toEqual(
    new Set(["busy busy"])
  )
})

test("stops a restore whose archived audit log was tampered with, and finishes it, audited, with the override", async () => {
  const fixture = await makeFixture()

  await writeEntries(3)
  await seal()
  await tamper(
    (transaction) => transaction`
    UPDATE audit_logs SET metadata = '{"enabled": false}'::jsonb WHERE seq = 2
  `
  )

  const backup = await takeBackup(fixture, "tampered.remitbak")
  const before = (await readAnchorLogText(fixture.logPath)) ?? ""

  const refused = await runRestoreCli(fixture, backup.archivePath, ["--yes"])
  const afterRefusal = (await readAnchorLogText(fixture.logPath)) ?? ""
  const sealsAfterRefusal = await client<{ count: string }[]>`
    SELECT count(*)::text AS count FROM audit_seals WHERE epoch > 0
  `

  const accepted = await runRestoreCli(fixture, backup.archivePath, [
    "--yes",
    "--accept-unverified-audit"
  ])
  const [override] = await client<{ actor_id: string; metadata: Record<string, unknown> }[]>`
    SELECT actor_id, metadata FROM audit_logs WHERE event = 'instance.restore.audit_unverified'
  `

  expect(refused.exitCode, refused.output).toBe(1)
  expect(refused.output).toContain("does not verify against the archive's checkpoint (row_edited)")
  expect(afterRefusal).toBe(before)
  expect(sealsAfterRefusal[0]?.count).toBe("0")
  expect(accepted.exitCode, accepted.output).toBe(0)
  expect(override).toMatchObject({
    actor_id: "remit:restore",
    metadata: { findingCodes: ["row_edited"] }
  })
})

async function makeFixture(): Promise<{ tempRoot: string; shimDir: string; logPath: string }> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "remit-restore-anchor-"))
  const shimDir = path.join(tempRoot, "bin")

  tempRoots.push(tempRoot)
  await mkdir(shimDir, { recursive: true })
  await writePgToolShims(shimDir, tempRoot)

  process.env.PATH = `${shimDir}${path.delimiter}${originalPath ?? ""}`

  return { tempRoot, shimDir, logPath: anchorLogPath(path.join(tempRoot, "audit")) }
}

async function writeEntries(count: number): Promise<void> {
  for (let entry = 0; entry < count; entry += 1) {
    await writeAuditEntry(database, "settings.mcp.updated", {
      actor: { type: "system", name: "probe", onBehalfOfUserId: null, authMethod: "none" },
      metadata: { enabled: true }
    })
  }
}

async function seal(): Promise<void> {
  const result = await runAuditSealingPass()

  if (result.status !== "sealed") throw new Error(`Unexpected pass result ${result.status}`)
}

// Tampering as the test database's superuser: the replica role switches off the insert-only
// guards, which no product code may do.
async function tamper(
  statements: (transaction: TransactionSql) => Promise<unknown>
): Promise<void> {
  await client.begin(async (transaction) => {
    await transaction`SET LOCAL session_replication_role = replica`
    await statements(transaction)
  })
}

// `remit:backup`, which takes a checkpoint before the dump and anchors it in the fixture's log.
async function takeBackup(
  fixture: { tempRoot: string },
  name: string
): Promise<{ archivePath: string }> {
  const { runBackup } = await import("../../backup/runBackup")
  const schema = await import("@/database/schema")

  return await runBackup(database, schema, {
    databaseUrl,
    destinationOverride: "local",
    dryRun: false,
    encryptionKey,
    help: false,
    output: path.join(fixture.tempRoot, "backups", name),
    remitAuditDir: path.join(fixture.tempRoot, "audit"),
    remitDataDir: fixture.tempRoot,
    skipStatusUpdate: true,
    yes: true
  })
}

// Runs the restore, and from the moment the `pg_restore` shim starts until it ends tries a sealing
// pass and a due checkpoint again and again. The lock is held well past the shim's end, through
// the migrations, so every try started in that window must find the chain busy.
async function restoreWhileSealing(
  fixture: { tempRoot: string; shimDir: string; logPath: string },
  archivePath: string
): Promise<{ run: RestoreRun; attempts: SealerAttempt[] }> {
  const signer = await loadAuditSigningKey()
  const attempts: SealerAttempt[] = []
  let finished = false
  const running = runRestoreCli(fixture, archivePath, ["--yes"]).finally(() => {
    finished = true
  })

  while (!finished) {
    if (
      (await exists(path.join(fixture.tempRoot, "pg_restore.started"))) &&
      !(await exists(path.join(fixture.tempRoot, "pg_restore.done")))
    ) {
      const pass = await runAuditSealingPass()
      const checkpoint = await takeDueAuditCheckpoint(signer, {
        logPath: fixture.logPath
      })

      attempts.push({ pass: pass.status, checkpoint: checkpoint.status })
    } else {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  return { run: await running, attempts }
}

async function runRestoreCli(
  fixture: { tempRoot: string; shimDir: string },
  archivePath: string,
  args: string[]
): Promise<RestoreRun> {
  const scriptPath = path.join(process.cwd(), "scripts", "restore.ts")
  const child = spawn(process.execPath, ["--import", "tsx", scriptPath, archivePath, ...args], {
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      PATH: `${fixture.shimDir}${path.delimiter}${originalPath ?? ""}`,
      REMIT_ALLOW_UNATTENDED_RESTORE: "1",
      REMIT_AUDIT_DIR: path.join(fixture.tempRoot, "audit"),
      REMIT_DATA_DIR: fixture.tempRoot
    },
    stdio: ["ignore", "pipe", "pipe"]
  })
  let output = ""

  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    output += chunk
  })
  child.stderr.on("data", (chunk: string) => {
    output += chunk
  })

  const exitCode = await new Promise<number>((resolve, reject) => {
    child.once("error", reject)
    child.once("close", (code) => resolve(code ?? 1))
  })

  return { exitCode, output }
}

// `pg_restore` marks when it starts and ends in the fixture's directory, which is how the test
// knows the restore is replacing the database.
async function writePgToolShims(directory: string, markerDirectory: string): Promise<void> {
  const exec =
    "docker compose -f ../../docker-compose.test.yml exec -T -e PGPASSWORD=remit_test database_test"
  const started = path.join(markerDirectory, "pg_restore.started")
  const done = path.join(markerDirectory, "pg_restore.done")

  if (process.platform === "win32") {
    await writeFile(
      path.join(directory, "pg_dump.cmd"),
      ["@echo off", `${exec} pg_dump -U remit_test -d remit_test %*`].join("\r\n")
    )
    await writeFile(
      path.join(directory, "pg_restore.cmd"),
      [
        "@echo off",
        "setlocal enabledelayedexpansion",
        `echo started> "${started}"`,
        "set ARGS=",
        ":loop",
        'if "%~1"=="" goto run',
        'if "%~1"=="--dbname" (',
        "  shift",
        "  shift",
        "  goto loop",
        ")",
        "set ARGS=!ARGS! %1",
        "shift",
        "goto loop",
        ":run",
        `${exec} pg_restore -U remit_test -d remit_test %ARGS%`,
        "set CODE=!ERRORLEVEL!",
        `echo done> "${done}"`,
        "exit /b !CODE!"
      ].join("\r\n")
    )
    return
  }

  const pgDumpPath = path.join(directory, "pg_dump")
  const pgRestorePath = path.join(directory, "pg_restore")

  await writeFile(
    pgDumpPath,
    ["#!/usr/bin/env sh", `${exec} pg_dump -U remit_test -d remit_test "$@"`].join("\n")
  )
  await writeFile(
    pgRestorePath,
    [
      "#!/usr/bin/env sh",
      `echo started > "${started}"`,
      'ARGS=""',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      "    --dbname=*) shift; continue ;;",
      "  esac",
      '  ARGS="$ARGS \\"$1\\""',
      "  shift",
      "done",
      `eval "${exec} pg_restore -U remit_test -d remit_test $ARGS"`,
      "CODE=$?",
      `echo done > "${done}"`,
      'exit "$CODE"'
    ].join("\n")
  )
  await chmod(pgDumpPath, 0o755)
  await chmod(pgRestorePath, 0o755)
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)

    return true
  } catch {
    return false
  }
}
