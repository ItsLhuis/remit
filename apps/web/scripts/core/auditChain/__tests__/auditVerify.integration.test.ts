import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import { writeAuditEntry } from "@/lib/audit"

import { type ObjectStore } from "@/lib/storage/objectStore"

import * as schema from "@/database/schema"

import { type CheckpointSigner } from "@/features/auditChain/services"
import { runAuditSealingPass } from "@/features/auditChain/systemWrites"

import { client, database } from "@/tests/integration/database"

import { ARCHIVE_FORMAT_VERSION } from "../../archive/header"
import { buildBackupManifest, serializeBackupManifest, sha256Hex } from "../../backup/manifest"
import { writeEncryptedTar } from "../../backup/writeArchive"
import { type AuditVerifyOptions } from "../args"
import { runAuditVerify } from "../runVerify"

const encryptionKey = Buffer.from("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "base64")

const signer = makeSigner()

// The archive holds no object, so its store is never asked for one.
const noObjects: ObjectStore = {
  listObjects: () => refuse(),
  headObject: () => refuse(),
  getObject: () => refuse(),
  putObject: () => refuse(),
  deleteObject: () => refuse(),
  ensureBucket: () => refuse()
}

let directory: string
let logPath: string

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "remit-audit-verify-"))
  logPath = path.join(directory, "audit", "anchors.jsonl")
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function sealEntries(count: number): Promise<void> {
  for (let entry = 0; entry < count; entry += 1) {
    await writeAuditEntry(database, "settings.mcp.updated", {
      actor: { type: "system", name: "probe", onBehalfOfUserId: null, authMethod: "none" },
      metadata: { enabled: true }
    })
  }

  await runAuditSealingPass()
}

function run(
  options: Partial<AuditVerifyOptions> = {},
  loadSigner = async (): Promise<CheckpointSigner> => signer
) {
  return runAuditVerify({
    database,
    schema,
    options: { since: false, anchors: [], json: false, ...options },
    anchorLogPath: logPath,
    encryptionKey,
    currentAppVersion: "1.0.0",
    loadSigner
  })
}

async function readVerifyEntries() {
  return client<{ actor_type: string; actor_id: string; metadata: Record<string, unknown> }[]>`
    SELECT actor_type::text, actor_id, metadata
    FROM audit_logs
    WHERE event = 'audit.verify.completed'
  `
}

async function readAnchorLines(): Promise<string[]> {
  return (await readFile(logPath, "utf8")).split("\n").slice(0, -1)
}

test("a verified run exits 0, takes an anchored checkpoint and is audited as the command", async () => {
  await sealEntries(2)

  const report = await run()
  const [entry] = await readVerifyEntries()

  expect(report).toMatchObject({
    outcome: "verified",
    exitCode: 0,
    findings: [],
    checkpoint: { taken: true, checkpointNo: "0" }
  })
  expect(await readAnchorLines()).toHaveLength(1)
  expect(entry).toEqual({
    actor_type: "host_cli",
    actor_id: "remit:audit",
    metadata: {
      outcome: "verified",
      since: false,
      sealsChecked: 1,
      rowsChecked: 2,
      findingCodes: [],
      checkpointNo: "0"
    }
  })
})

test("a run that finds tampering exits 1 and signs no checkpoint over it", async () => {
  await sealEntries(2)
  await client.begin(async (transaction) => {
    await transaction`SET LOCAL session_replication_role = replica`
    await transaction`UPDATE audit_logs SET event = 'settings.email.updated' WHERE seq = 1`
  })

  const report = await run()
  const [entry] = await readVerifyEntries()
  const [checkpoints] = await client<{ count: number }[]>`
    SELECT count(*)::integer AS count FROM evidence_checkpoints
  `

  expect(report).toMatchObject({
    outcome: "tampering",
    exitCode: 1,
    checkpoint: { taken: false, reason: "not_verified" }
  })
  expect(checkpoints?.count).toBe(0)
  expect(entry?.metadata).toMatchObject({ outcome: "tampering", findingCodes: ["row_edited"] })
})

test("a run with no signing key still verifies, and says it took no checkpoint", async () => {
  await sealEntries(1)

  const report = await run({}, () => Promise.reject(new Error("no key here")))

  expect(report).toMatchObject({
    outcome: "verified",
    exitCode: 0,
    checkpoint: { taken: false, reason: "no_signing_key" },
    findings: [expect.objectContaining({ code: "checkpoint_not_taken", severity: "warning" })]
  })
})

test("an extra anchor file is compared, and an archive with no checkpoint cannot be verified against", async () => {
  await sealEntries(1)
  await run()

  const copy = path.join(directory, "copy.jsonl")
  const archive = path.join(directory, "backup.remitbak")

  await writeFile(copy, await readFile(logPath))
  await writeArchive(archive)

  const report = await run({ anchors: [copy, archive] })

  expect(report).toMatchObject({
    outcome: "unverifiable",
    exitCode: 2,
    checked: { anchorLines: 2 },
    checkpoint: { taken: false, reason: "not_verified" },
    findings: [expect.objectContaining({ code: "anchor_unanchored", anchor: archive })]
  })
})

test("an anchor that cannot be read exits 2, naming it, and the run is still audited once", async () => {
  await sealEntries(1)
  const absent = path.join(directory, "absent.jsonl")

  const report = await run({ anchors: [absent] })
  const entries = await readVerifyEntries()

  expect(report).toMatchObject({
    outcome: "unverifiable",
    exitCode: 2,
    checkpoint: { taken: false, reason: "not_verified" },
    findings: [
      expect.objectContaining({
        code: "anchor_unreadable",
        severity: "unverifiable",
        anchor: absent
      })
    ]
  })
  expect(entries).toHaveLength(1)
  expect(entries[0]?.metadata).toMatchObject({
    outcome: "unverifiable",
    findingCodes: ["anchor_unreadable"],
    checkpointNo: null
  })
})

test("an archive of a format version this build does not read exits 2, naming it", async () => {
  await sealEntries(1)
  const archive = path.join(directory, "other-version.remitbak")

  await writeArchive(archive)
  await replaceFormatVersion(archive, ARCHIVE_FORMAT_VERSION - 1)

  const report = await run({ anchors: [archive] })

  expect(report).toMatchObject({
    outcome: "unverifiable",
    exitCode: 2,
    checkpoint: { taken: false, reason: "not_verified" },
    findings: [
      expect.objectContaining({
        code: "anchor_unreadable",
        severity: "unverifiable",
        anchor: archive
      })
    ]
  })
})

test("a run that fails while reading rethrows its error and is still audited while the database answers", async () => {
  await sealEntries(1)

  const failed = runAuditVerify({
    database,
    schema,
    options: { since: false, anchors: [], json: false },
    anchorLogPath: directory,
    encryptionKey,
    currentAppVersion: "1.0.0",
    loadSigner: async () => signer
  })

  await expect(failed).rejects.toThrow(/EISDIR/)
  expect((await readVerifyEntries()).map((entry) => entry.metadata)).toEqual([
    {
      outcome: "failed",
      since: false,
      sealsChecked: 0,
      rowsChecked: 0,
      findingCodes: [],
      checkpointNo: null
    }
  ])
})

async function writeArchive(archivePath: string): Promise<void> {
  const dump = Buffer.from("database dump")
  const dumpPath = path.join(directory, "remit.dump")
  const dumpSha256 = createHash("sha256").update(dump).digest("hex")
  const checksums = Buffer.from(`${dumpSha256}  database/remit.dump\n`)
  const manifest = buildBackupManifest({
    appVersion: "1.0.0",
    auditCheckpoint: null,
    checksumsSha256: sha256Hex(checksums),
    components: {
      database: { size: dump.length, sha256: dumpSha256 },
      objects: {
        buckets: {
          public: { fileCount: 0, totalSize: 0 },
          documents: { fileCount: 0, totalSize: 0 }
        },
        contentTypes: {}
      }
    },
    createdAt: "2026-12-01T12:00:00.000Z",
    destination: "local",
    encryptionKey,
    schemaMigrationId: "0001_initial"
  })

  await writeFile(dumpPath, dump)
  await writeEncryptedTar({
    checksums,
    databaseDump: { path: dumpPath, sha256: dumpSha256, size: dump.length },
    encryptionKey,
    manifest: serializeBackupManifest(manifest),
    objects: [],
    outputPath: archivePath,
    store: noObjects
  })
}

// Offset 10 of the plaintext header (`archive/header.ts`). The key fingerprint, the ciphertext and
// the checksums stay valid, so the version is the only reason to refuse the archive.
async function replaceFormatVersion(archivePath: string, version: number): Promise<void> {
  const archive = await readFile(archivePath)

  archive.writeUInt16BE(version, 10)
  await writeFile(archivePath, archive)
}

function refuse(): never {
  throw new Error("The archive holds no object")
}

function makeSigner(): CheckpointSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const { x } = publicKey.export({ format: "jwk" })

  return {
    publicKey: Buffer.from(x ?? "", "base64url"),
    sign: (message) => sign(null, message, privateKey)
  }
}
