import { mkdir, rm } from "node:fs/promises"
import path from "node:path"

import { anchorLogPath } from "@/lib/auditChain/anchorLog"
import { AuditSigningKeyError, loadAuditSigningKey } from "@/lib/auditChain/signingKey"
import { type ObjectStore } from "@/lib/storage/objectStore"

import { type CheckpointEntry, type CheckpointSigner } from "@/features/auditChain/services"

import pkg from "@/package.json"

import {
  writeOperationalAudit,
  type OperationalAuditActor,
  type WriteOperationalAuditInput
} from "../audit/operationalAudit"
import { redactOperationalError } from "../cli/redact"
import { type BackupDestination, type BackupDestinationAdapter } from "../destination"

import { buildConfiguredDestinationAdapter } from "./credentials"
import { dumpDatabaseToTempFile, type DatabaseDumpDescriptor } from "./databaseDump"
import { DEFAULT_BACKUP_DIRNAME } from "./filename"
import { buildBackupManifest, serializeBackupManifest, sha256Hex } from "./manifest"
import { buildChecksumsFile, totalArchivedObjects } from "./objectPlan"
import { collectArchivedObjects, type CollectedObjects } from "./objects"
import { buildBackupPlan, getLatestAppliedMigrationId, type BackupPlan } from "./plan"
import { updateBackupFailure, updateBackupSuccess } from "./statusUpdate"
import {
  enforceLocalRetention,
  enforceRemoteRetention,
  uploadArchive,
  writeEncryptedTar
} from "./writeArchive"

type Database = typeof import("@/database").database
type Schema = typeof import("@/database/schema")

export class BackupCliError extends Error {}

// How an archive anchors the audit chain (archive format 3). `take`: a new checkpoint, signed with
// the key `REMIT_AUDIT_SIGNING_KEY_FILE` names, and refused without one, which `remit:backup` and
// the scheduled backup do. `latest`: the newest checkpoint already stored, which needs no key, for
// the backups another command takes on its way: the pre-restore snapshot, which must leave the
// anchor log as the restore found it, and the pre-rotation backup of
// `remit:rotate-encryption-key`, which signs nothing.
export type BackupAuditCheckpoint = "take" | "latest"

export type BackupResult = {
  archivePath: string
  manifest: ReturnType<typeof buildBackupManifest>
  // Files the archive lacks: `uploads` rows whose object was already gone (an interrupted delete)
  // and objects deleted while the backup read them. Reported rather than fatal (`objects.ts`).
  missingObjectCount: number
  // Objects the buckets hold under a key no archive can carry, which the application never mints.
  // Left out, and reported so an operator sharing a bucket learns it holds something not backed up.
  unarchivableObjectCount: number
  wrote: boolean
}

export type ExecuteBackupOptions = {
  databaseUrl: string
  destinationOverride?: BackupDestination
  encryptionKey: Buffer
  // The one hook the interactive command needs: the moment the plan exists is also the moment there
  // is something to show an operator and, for a local path, something to ask them. Everything else
  // the CLI adds is presentation around this call, which is why the worker can use this function
  // without a spinner ever reaching the pino log stream.
  onPlanned?: (plan: BackupPlan) => Promise<void>
  output: string | null
  remitDataDir: string
  // The directory whose anchor log a taken checkpoint is appended to; `REMIT_AUDIT_DIR` when absent
  // (`features/auditChain/checkpointWrites.ts`).
  remitAuditDir?: string
  skipStatusUpdate?: boolean
  // The audit actor: `remit:backup` from the host, or `backup.run.sweep` on the schedule. Both
  // write the same events against the same status columns, and this is what tells the two apart
  // when reading the trail.
  actor: OperationalAuditActor
  auditCheckpoint: BackupAuditCheckpoint
}

// The whole backup, with no presentation and no prompts: plan, dump, archive, upload, prune, record.
// Both entry points run exactly this — `runBackup.ts` wraps it for the operator and
// `features/backups/jobs.ts` calls it on the schedule — so a `.remitbak` archive has one producer
// and `pnpm remit:restore` has one format to accept.
export async function executeBackup(
  database: Database,
  schema: Schema,
  options: ExecuteBackupOptions
): Promise<BackupResult> {
  let settingsRow: Awaited<ReturnType<Database["query"]["settings"]["findFirst"]>>

  try {
    settingsRow = await database.query.settings.findFirst()

    const store = await loadRuntimeObjectStore()
    const plan = await buildBackupPlan(
      database,
      options.destinationOverride ?? settingsRow?.backupDestination ?? "local",
      settingsRow,
      options
    )
    const destinationAdapter =
      plan.destination === "local"
        ? null
        : buildConfiguredDestinationAdapter(plan.destination, settingsRow)

    await options.onPlanned?.(plan)

    const result = await writeBackupArchive(
      { database, schema, store },
      plan,
      options,
      destinationAdapter
    )

    if (!options.skipStatusUpdate) {
      await updateBackupSuccess(database, schema, settingsRow?.id ?? null)
      await writeBackupAudit(database, schema, "instance.backup.completed", {
        actor: options.actor,
        metadata: {
          destination: plan.destination,
          archive: plan.archiveUri,
          archiveAppVersion: result.manifest.appVersion,
          schemaMigrationId: result.manifest.schemaMigrationId
        }
      })
    }

    return result
  } catch (error) {
    if (!options.skipStatusUpdate) {
      try {
        await updateBackupFailure(
          database,
          schema,
          settingsRow?.id ?? null,
          redactBackupReason(error)
        )
      } catch {
        // Status persistence failure on the failure path must not mask the original error.
      }

      await writeBackupAudit(database, schema, "instance.backup.failed", {
        actor: options.actor,
        metadata: {
          destination: options.destinationOverride ?? settingsRow?.backupDestination ?? "local",
          reason: redactBackupReason(error)
        }
      })
    }

    throw error
  }
}

async function writeBackupArchive(
  { database, schema, store }: { database: Database; schema: Schema; store: ObjectStore },
  plan: BackupPlan,
  options: ExecuteBackupOptions,
  destinationAdapter: BackupDestinationAdapter | null
): Promise<BackupResult> {
  if (options.encryptionKey.length !== 32) {
    throw new BackupCliError("REMIT_ENCRYPTION_KEY must decode to 32 bytes.")
  }

  const tempDir = path.join(path.resolve(options.remitDataDir), DEFAULT_BACKUP_DIRNAME, ".tmp")
  await mkdir(tempDir, { recursive: true })

  // Before the dump, never after: the dump then holds the seal the checkpoint signs, and a restore
  // can check the restored chain against it.
  const auditCheckpoint = await readAuditCheckpoint(options)
  const dump: DatabaseDumpDescriptor = await dumpDatabaseToTempFile(options.databaseUrl, tempDir)

  let collected: CollectedObjects

  // Collected after the dump, never before: every file the dump references was already stored, so
  // the only file the archive can lack is one deleted while the backup ran.
  try {
    collected = await collectArchivedObjects(
      store,
      async () =>
        await database
          .select({ bucket: schema.uploads.bucket, path: schema.uploads.path })
          .from(schema.uploads)
    )
  } catch (error) {
    await rm(dump.path, { force: true })

    throw error
  }

  const { objects, missingObjectCount, unarchivableObjectCount } = collected
  const checksums = buildChecksumsFile(dump, objects)
  const checksumsBuffer = Buffer.from(checksums, "utf8")
  const manifest = buildBackupManifest({
    appVersion: pkg.version,
    auditCheckpoint,
    checksumsSha256: sha256Hex(checksumsBuffer),
    components: {
      database: { size: dump.size, sha256: dump.sha256 },
      objects: {
        buckets: totalArchivedObjects(objects),
        contentTypes: Object.fromEntries(
          objects.map((object) => [object.archivePath, object.contentType])
        )
      }
    },
    createdAt: new Date().toISOString(),
    destination: plan.destination,
    encryptionKey: options.encryptionKey,
    schemaMigrationId: await getLatestAppliedMigrationId(database)
  })

  try {
    await writeEncryptedTar({
      checksums: checksumsBuffer,
      databaseDump: dump,
      encryptionKey: options.encryptionKey,
      manifest: serializeBackupManifest(manifest),
      objects,
      outputPath: plan.outputPath,
      store
    })
  } finally {
    await rm(dump.path, { force: true })
  }

  // Only an archive Remit named and placed itself is pruned around. One written to --output — every
  // pre-restore snapshot and pre-rotation backup among them — is the operator's to keep.
  if (plan.destination === "local" && options.output === null) await enforceLocalRetention(plan)

  if (plan.destination !== "local") {
    if (!destinationAdapter || !plan.objectKey) {
      throw new BackupCliError("Remote backup destination was not configured.")
    }

    await uploadArchive(destinationAdapter, plan.outputPath, plan.objectKey)
    await enforceRemoteRetention(destinationAdapter, plan)
  }

  return {
    archivePath: plan.archiveUri,
    manifest,
    missingObjectCount,
    unarchivableObjectCount,
    wrote: true
  }
}

// The chain's door is imported when a backup runs, as `@/lib/storage/s3` is below: it loads
// `@/database`, which validates the environment as it loads. `not_due` means nothing is sealed yet,
// so there is nothing to anchor. A busy chain outlasted the forced checkpoint's wait, which only a
// restore holding the sealer's lock does, and a restore holds the backup lock too.
async function readAuditCheckpoint(options: ExecuteBackupOptions): Promise<CheckpointEntry | null> {
  const { getLatestAuditCheckpoint, takeForcedAuditCheckpoint } =
    await import("@/features/auditChain/server")

  if (options.auditCheckpoint === "latest") return await getLatestAuditCheckpoint()

  const taken = await takeForcedAuditCheckpoint(await loadBackupSigner(), {
    logPath:
      options.remitAuditDir === undefined
        ? undefined
        : anchorLogPath(path.resolve(options.remitAuditDir))
  })

  switch (taken.status) {
    case "taken":
      return taken.entry
    case "not_due":
      return null
    case "busy":
      throw new BackupCliError(
        "Refusing backup: the audit chain is busy, so no checkpoint could be taken for the archive. Run the backup again once the restore holding it has finished."
      )
  }
}

// An archive of `remit:backup` must anchor the audit chain (archive format 3), so a run that cannot
// sign refuses before it dumps anything rather than write an archive a restore cannot check.
async function loadBackupSigner(): Promise<CheckpointSigner> {
  try {
    return await loadAuditSigningKey()
  } catch (error) {
    if (!(error instanceof AuditSigningKeyError)) throw error

    throw new BackupCliError(
      `Refusing backup: a backup signs a checkpoint of the audit log into its archive, and no signing key is readable here. ${error.message}`
    )
  }
}

// Imported when a backup runs rather than at module load: `lib/storage/s3.ts` validates the whole
// environment as it loads, and the CLI entry points load `.env` only once they start.
async function loadRuntimeObjectStore(): Promise<ObjectStore> {
  const { storage } = await import("@/lib/storage/s3")

  return storage
}

// Swallowed rather than surfaced: the archive is already written and uploaded by the time this runs,
// and failing the backup over a missing trail entry would discard a good archive.
async function writeBackupAudit<
  TEvent extends "instance.backup.completed" | "instance.backup.failed"
>(
  database: Database,
  schema: Schema,
  event: TEvent,
  entry: WriteOperationalAuditInput<TEvent>["entry"]
): Promise<void> {
  try {
    await writeOperationalAudit({ database, schema, event, entry })
  } catch (auditError) {
    console.warn(`Failed to write backup audit entry: ${String(auditError)}`)
  }
}

export function redactBackupReason(error: unknown): string {
  return redactOperationalError(error, {
    hint: (message) => {
      if (message.includes("spawn pg_dump ENOENT")) {
        return "pg_dump is not installed on this machine. Run the backup in the worker container with docker compose exec -w /app/apps/web worker pnpm remit:backup, or install the PostgreSQL 18 client locally and retry."
      }

      if (message.includes("ECONNREFUSED") || message.startsWith("Failed query:")) {
        return "Database unavailable. Run pnpm services:up first and confirm the container running the backup can reach PostgreSQL."
      }

      return null
    }
  })
}
