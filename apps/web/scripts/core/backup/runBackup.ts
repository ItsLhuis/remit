import * as p from "@clack/prompts"

import chalk from "chalk"

import {
  acquireBackupLock,
  findBackupLockHolder,
  releaseBackupLock
} from "@/lib/backups/backupLock"
import { describeBackupLockHolder } from "@/lib/backups/backupLockHolder"

import pkg from "@/package.json"

import { exitOnCancel } from "../cli/exitOnCancel"
import { type BackupDestination } from "../destination"
import { formatBytes } from "../utils/format"
import { pathExists } from "../utils/fs"

import { type BackupCliOptions } from "./args"
import {
  type BackupAuditCheckpoint,
  BackupCliError,
  executeBackup,
  redactBackupReason,
  type BackupResult
} from "./executeBackup"
import { buildBackupManifest } from "./manifest"
import { totalArchivedObjects } from "./objectPlan"
import { listArchivedObjects } from "./objects"
import {
  buildBackupPlan,
  getLatestAppliedMigrationId,
  readBackupSettings,
  type BackupPlan
} from "./plan"

type Database = typeof import("@/database").database
type DatabaseClient = typeof import("@/database").client
type Schema = typeof import("@/database/schema")
type ObjectTotals = ReturnType<typeof totalArchivedObjects>

type ListedObjectTotals = {
  totals: ObjectTotals
  unarchivableObjectCount: number
}

const BACKUP_ACTOR = { type: "host_cli", command: "remit:backup" } as const

// `auditCheckpoint` is `take` unless a command takes the backup on its way (`BackupAuditCheckpoint`).
export type RunBackupOptions = BackupCliOptions & {
  auditCheckpoint?: BackupAuditCheckpoint
  databaseUrl: string
  destinationOverride?: BackupDestination
  encryptionKey: Buffer
  remitAuditDir?: string
  remitDataDir: string
  skipStatusUpdate?: boolean
}

export { BackupCliError, redactBackupReason, type BackupResult }

// `pnpm remit:backup` under the backup lock (`lib/backups/backupLock.ts`). A held lock is refused
// with the holder named rather than waited on. Waiting was rejected: the realistic holders are a
// restore and a key rotation, each of which can run for as long as its archive is large, and an
// operator — or a host cron entry — left blocked behind one has no idea why the command hangs, while
// a backup that starts the moment a restore finishes archives a database nobody has checked yet.
// The refusal costs one re-run and says exactly when to make it. A dry run writes nothing, so it
// takes no lock and is never refused.
//
// `runBackup` itself stays unlocked: the pre-restore snapshot and the pre-rotation backup call it
// from inside an operation that already holds the lock, and must never be refused by it.
export async function runOperatorBackup(
  client: DatabaseClient,
  database: Database,
  schema: Schema,
  options: RunBackupOptions
): Promise<BackupResult> {
  if (options.dryRun) return await runBackup(database, schema, options)

  const lock = await acquireBackupLock(client, "manual-backup")

  if (!lock) {
    const holder = describeBackupLockHolder(await findBackupLockHolder(client))

    throw new BackupCliError(
      `Refusing backup: ${holder} holds the backup lock. Run pnpm remit:backup again once it has finished.`
    )
  }

  try {
    return await runBackup(database, schema, options)
  } finally {
    await releaseBackupLock(lock)
  }
}

// The operator-facing wrapper around `executeBackup`. Everything it adds is presentation — spinners,
// the plan note, the overwrite confirmation — and it adds it through the one `onPlanned` hook rather
// than by owning a second copy of the pipeline. The split exists because the scheduled path runs in
// the worker, whose stdout is the pino log stream an operator reads to find an error; clack's box
// drawing interleaved into that stream is a real operational cost, not a cosmetic one.
export async function runBackup(
  database: Database,
  schema: Schema,
  options: RunBackupOptions
): Promise<BackupResult> {
  if (options.dryRun) return await runBackupDryRun(database, options)

  const planSpinner = p.spinner()
  const archiveSpinner = p.spinner()
  const progress = { planned: false }

  planSpinner.start("Building backup plan...")

  try {
    const result = await executeBackup(database, schema, {
      ...options,
      actor: BACKUP_ACTOR,
      auditCheckpoint: options.auditCheckpoint ?? "take",
      onPlanned: async (plan) => {
        planSpinner.stop("Backup plan ready.")
        progress.planned = true

        p.note(formatPlan(plan, (await listObjectTotals()).totals), "Plan")

        if (plan.destination === "local") await confirmOverwrite(plan.outputPath, options.yes)

        archiveSpinner.start(
          plan.destination === "local"
            ? "Writing encrypted backup archive..."
            : "Writing encrypted backup archive and uploading..."
        )
      }
    })

    archiveSpinner.stop(
      result.manifest.destination === "local"
        ? "Encrypted archive written."
        : "Encrypted archive uploaded."
    )

    if (result.missingObjectCount > 0) {
      p.log.warn(
        `${result.missingObjectCount} stored file(s) could not be archived: the database names them but they were missing from object storage, or they were deleted while the backup ran.`
      )
    }

    warnAboutUnarchivableObjects(result.unarchivableObjectCount)

    return result
  } catch (error) {
    // Which spinner is still spinning is the only thing that says where the run died, and the hook
    // that would tell us runs inside the call above. A field rather than a `let`, because a variable
    // assigned only in a callback keeps its initial narrowing here and the branch reads as dead.
    if (progress.planned) {
      archiveSpinner.stop("Archive write failed.")
    } else {
      planSpinner.stop("Backup plan failed.")
    }

    throw error
  }
}

async function runBackupDryRun(
  database: Database,
  options: RunBackupOptions
): Promise<BackupResult> {
  const planSpinner = p.spinner()

  planSpinner.start("Building backup plan...")

  try {
    const settingsRow = await readBackupSettings(database)
    const plan = await buildBackupPlan(
      database,
      options.destinationOverride ?? settingsRow?.backupDestination ?? "local",
      settingsRow,
      options
    )
    const { totals: objectTotals, unarchivableObjectCount } = await listObjectTotals()

    planSpinner.stop("Backup plan ready.")

    p.note(formatPlan(plan, objectTotals), "Dry run")

    warnAboutUnarchivableObjects(unarchivableObjectCount)

    return {
      archivePath: plan.archiveUri,
      manifest: buildBackupManifest({
        appVersion: pkg.version,
        auditCheckpoint: null,
        checksumsSha256: "0".repeat(64),
        components: {
          database: { size: 0, sha256: "0".repeat(64) },
          objects: { buckets: objectTotals, contentTypes: {} }
        },
        createdAt: new Date().toISOString(),
        destination: plan.destination,
        encryptionKey: options.encryptionKey,
        schemaMigrationId: await getLatestAppliedMigrationId(database)
      }),
      missingObjectCount: 0,
      unarchivableObjectCount,
      wrote: false
    }
  } catch (error) {
    planSpinner.stop("Backup plan failed.")

    throw error
  }
}

async function confirmOverwrite(outputPath: string, yes: boolean): Promise<void> {
  if (!(await pathExists(outputPath))) return
  if (yes) return

  const confirmed = await p.confirm({
    message: `Overwrite existing backup at ${outputPath}?`,
    initialValue: false
  })

  exitOnCancel(confirmed, "Backup cancelled.")

  if (!confirmed) {
    p.cancel("No archive was written.")
    process.exit(0)
  }
}

// What the buckets hold as the plan is shown, for the operator's note and a dry run only: the backup
// itself lists them again after the database dump (`objects.ts`'s `collectArchivedObjects`), so the
// scheduled path, which shows nothing, never pays for this listing.
async function listObjectTotals(): Promise<ListedObjectTotals> {
  const { storage } = await import("@/lib/storage/s3")
  const { objects, unarchivableObjectCount } = await listArchivedObjects(storage)

  return { totals: totalArchivedObjects(objects), unarchivableObjectCount }
}

// Counted, never named: a public key is the only thing between its object and an anonymous reader.
function warnAboutUnarchivableObjects(count: number): void {
  if (count === 0) return

  p.log.warn(
    `${count} object(s) in the storage buckets were left out: their keys are not ones Remit writes and a backup archive cannot hold them. Remit's buckets should hold nothing else.`
  )
}

function formatPlan(plan: BackupPlan, objectTotals: ObjectTotals): string {
  return [
    `${chalk.bold("Destination")}: ${plan.destination}`,
    `${chalk.bold("Archive")}: ${plan.archiveUri}`,
    `${chalk.bold("Stored files (public)")}: ${objectTotals.public.fileCount} files, ${formatBytes(objectTotals.public.totalSize)}`,
    `${chalk.bold("Stored files (documents)")}: ${objectTotals.documents.fileCount} files, ${formatBytes(objectTotals.documents.totalSize)}`,
    "",
    chalk.bold("Tables"),
    ...plan.tableNames.map((table) => `  ${table}`)
  ].join("\n")
}

export function formatBackupError(error: unknown): string {
  if (error instanceof BackupCliError) return error.message

  return (
    redactBackupReason(error) ||
    "Backup failed. Run pnpm services:up first and confirm database and filesystem access."
  )
}
