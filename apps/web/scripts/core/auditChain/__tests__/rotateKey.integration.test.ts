import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { writeAuditEntry } from "@/lib/audit"

import {
  AUDIT_SIGNING_KEY_FILE_VARIABLE,
  createAuditSigningKeyFile,
  loadAuditSigningKey
} from "@/lib/auditChain/signingKey"

import * as schema from "@/database/schema"

import { AUDIT_SEALER_LOCK_ID } from "@/features/auditChain/chainTransaction"
import { takeForcedAuditCheckpoint } from "@/features/auditChain/server"
import { computeKeyId } from "@/features/auditChain/services"
import { runAuditSealingPass } from "@/features/auditChain/systemWrites"

import { client, database } from "@/tests/integration/database"

import { runAuditRotateKey } from "../runRotateKey"
import { runAuditVerify } from "../runVerify"

// The wait for the sealer's lock, about fifteen seconds, ends at once, so a test holding the lock
// stays quick.
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: async () => undefined
}))

let directory: string
let logPath: string
let keyPath: string
let environment: Record<string, string>

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "remit-audit-rotate-"))
  logPath = path.join(directory, "audit", "anchors.jsonl")
  keyPath = path.join(directory, "secrets", "audit-signing.key")
  environment = { [AUDIT_SIGNING_KEY_FILE_VARIABLE]: keyPath }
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

// The worker after its restart: it reads the key file again and signs the next checkpoint with it.
async function checkpointWithKeyFile(): Promise<void> {
  const result = await takeForcedAuditCheckpoint(await loadAuditSigningKey(environment), {
    logPath
  })

  expect(result.status).toBe("taken")
}

function verify() {
  return runAuditVerify({
    database,
    schema,
    options: { since: false, anchors: [], json: false },
    anchorLogPath: logPath,
    encryptionKey: Buffer.alloc(32),
    currentAppVersion: "1.0.0",
    loadSigner: () => loadAuditSigningKey(environment)
  })
}

async function readAnchorLines(): Promise<{ kind: string; body: Record<string, unknown> }[]> {
  const text = await readFile(logPath, "utf8")

  return text
    .split("\n")
    .slice(0, -1)
    .map((line) => JSON.parse(line))
}

async function readKeyEntries(event: string) {
  return client<{ actor_type: string; actor_id: string; metadata: Record<string, unknown> }[]>`
    SELECT actor_type::text, actor_id, metadata FROM audit_logs WHERE event = ${event}
  `
}

test("an endorsed rotation replaces the key file, is audited, and the chain signed by both keys verifies", async () => {
  const old = await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  const oldKeyId = computeKeyId(old.key.publicKey)

  await sealEntries(2)
  await checkpointWithKeyFile()

  const report = await runAuditRotateKey({ lost: false, anchorLogPath: logPath, environment })
  const newKeyId = computeKeyId((await loadAuditSigningKey(environment)).publicKey)

  await sealEntries(1)
  await checkpointWithKeyFile()

  const verified = await verify()

  expect(report).toEqual({
    outcome: "rotated",
    exitCode: 0,
    keyId: newKeyId,
    previousKeyId: oldKeyId,
    checkpointNo: "1"
  })
  expect(
    (await readAnchorLines()).map((line) => [line.kind, line.body.key_id, line.body.endorses])
  ).toEqual([
    ["checkpoint", oldKeyId, undefined],
    ["checkpoint", oldKeyId, newKeyId],
    ["checkpoint", newKeyId, undefined],
    ["checkpoint", newKeyId, undefined]
  ])
  expect(await readKeyEntries("audit.signing_key.rotated")).toEqual([
    {
      actor_type: "host_cli",
      actor_id: "remit:audit",
      metadata: { keyId: newKeyId, previousKeyId: oldKeyId, checkpointNo: "1" }
    }
  ])
  await expect(stat(`${keyPath}.next`)).rejects.toThrow(/ENOENT/)
  expect(verified).toMatchObject({ outcome: "verified", exitCode: 0, findings: [] })
})

test("a rotation with nothing sealed refuses and leaves the key file as it was", async () => {
  const old = await createAuditSigningKeyFile(keyPath, { keepExisting: false })

  const report = await runAuditRotateKey({ lost: false, anchorLogPath: logPath, environment })

  expect(report).toEqual({ outcome: "no_seal", exitCode: 2 })
  expect((await loadAuditSigningKey(environment)).publicKey.equals(old.key.publicKey)).toBe(true)
  await expect(stat(`${keyPath}.next`)).rejects.toThrow(/ENOENT/)
})

test("a lost-key reset writes an unendorsed key, a signed key_reset line and an audited entry, and verify warns", async () => {
  const lost = await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  await sealEntries(2)
  await checkpointWithKeyFile()
  await rm(keyPath)

  const report = await runAuditRotateKey({ lost: true, anchorLogPath: logPath, environment })
  const newKeyId = computeKeyId((await loadAuditSigningKey(environment)).publicKey)
  const verified = await verify()

  expect(report).toEqual({
    outcome: "reset",
    exitCode: 0,
    keyId: newKeyId,
    checkpoint: { taken: true, checkpointNo: "1" }
  })
  expect((await readAnchorLines()).map((line) => [line.kind, line.body.key_id])).toEqual([
    ["checkpoint", computeKeyId(lost.key.publicKey)],
    ["key_reset", newKeyId],
    ["checkpoint", newKeyId],
    ["checkpoint", newKeyId]
  ])
  expect(await readKeyEntries("audit.signing_key.reset")).toEqual([
    { actor_type: "host_cli", actor_id: "remit:audit", metadata: { keyId: newKeyId } }
  ])
  expect(verified).toMatchObject({
    outcome: "verified",
    exitCode: 0,
    findings: [expect.objectContaining({ code: "anchor_key_reset", severity: "warning", line: 2 })]
  })
})

test("a lost-key reset refuses while the key file still holds a key", async () => {
  await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  await sealEntries(1)

  const reset = runAuditRotateKey({ lost: true, anchorLogPath: logPath, environment })

  await expect(reset).rejects.toThrow(/still holds a key/)
  expect(await readKeyEntries("audit.signing_key.reset")).toEqual([])
})

test("a key swapped with no endorsement and no key_reset line is tampering", async () => {
  await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  await sealEntries(2)
  await checkpointWithKeyFile()
  await rm(keyPath)
  await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  await sealEntries(1)
  await checkpointWithKeyFile()

  const verified = await verify()

  expect(verified).toMatchObject({ outcome: "tampering", exitCode: 1 })
  expect(verified.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "anchor_key_unendorsed", severity: "tampering", line: 2 }),
      expect.objectContaining({ code: "checkpoint_key_untrusted", checkpointNo: "1" })
    ])
  )
})

test("a staged key left by a run that stopped before anchoring is replaced by the next run", async () => {
  await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  await sealEntries(1)
  await writeFile(`${keyPath}.next`, "left behind\n")

  const report = await runAuditRotateKey({ lost: false, anchorLogPath: logPath, environment })

  expect(report).toMatchObject({
    outcome: "rotated",
    keyId: computeKeyId((await loadAuditSigningKey(environment)).publicKey)
  })
})

test("a rotation refuses while another holder has the sealer's lock and leaves the key file as it was", async () => {
  const old = await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  await sealEntries(1)

  const holder = await client.reserve()

  try {
    await holder`SELECT pg_advisory_lock(${AUDIT_SEALER_LOCK_ID}::bigint)`

    const report = await runAuditRotateKey({ lost: false, anchorLogPath: logPath, environment })

    expect(report).toEqual({ outcome: "busy", exitCode: 2 })
    expect((await loadAuditSigningKey(environment)).publicKey.equals(old.key.publicKey)).toBe(true)
    await expect(stat(`${keyPath}.next`)).rejects.toThrow(/ENOENT/)
    expect(await readKeyEntries("audit.signing_key.rotated")).toEqual([])
  } finally {
    await holder`SELECT pg_advisory_unlock(${AUDIT_SEALER_LOCK_ID}::bigint)`
    holder.release()
  }
})

test("a lost-key reset refuses while another holder has the sealer's lock and changes nothing", async () => {
  await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  await sealEntries(1)
  await checkpointWithKeyFile()
  await rm(keyPath)

  const linesBefore = await readAnchorLines()
  const holder = await client.reserve()

  try {
    await holder`SELECT pg_advisory_lock(${AUDIT_SEALER_LOCK_ID}::bigint)`

    const report = await runAuditRotateKey({ lost: true, anchorLogPath: logPath, environment })

    expect(report).toEqual({ outcome: "busy", exitCode: 2 })
    await expect(stat(keyPath)).rejects.toThrow(/ENOENT/)
    await expect(stat(`${keyPath}.next`)).rejects.toThrow(/ENOENT/)
    expect(await readKeyEntries("audit.signing_key.reset")).toEqual([])
    expect(await readAnchorLines()).toEqual(linesBefore)
  } finally {
    await holder`SELECT pg_advisory_unlock(${AUDIT_SEALER_LOCK_ID}::bigint)`
    holder.release()
  }
})

test("a rotation that cannot read the current key fails and names the lost-key reset", async () => {
  await sealEntries(1)

  const rotation = runAuditRotateKey({ lost: false, anchorLogPath: logPath, environment })

  await expect(rotation).rejects.toThrow(/rotate-key --lost/)
  await expect(stat(`${keyPath}.next`)).rejects.toThrow(/ENOENT/)
  expect(await readKeyEntries("audit.signing_key.rotated")).toEqual([])
})

// The key change commits before its anchor line is appended, so a failed append leaves an entry
// naming a key that was discarded; the failure names that key so the entry can be explained.
test("a rotation whose anchor line cannot be written discards the new key and names the one its entry records", async () => {
  const old = await createAuditSigningKeyFile(keyPath, { keepExisting: false })
  await sealEntries(1)
  await writeFile(path.join(directory, "audit"), "a file where the directory should be")

  const rotation = runAuditRotateKey({ lost: false, anchorLogPath: logPath, environment })

  await rotation.catch(() => undefined)

  const entries = await readKeyEntries("audit.signing_key.rotated")

  expect(entries).toHaveLength(1)
  await expect(rotation).rejects.toThrow(String(entries[0]?.metadata.keyId))
  expect((await loadAuditSigningKey(environment)).publicKey.equals(old.key.publicKey)).toBe(true)
  await expect(stat(`${keyPath}.next`)).rejects.toThrow(/ENOENT/)
})

test("a lost-key reset whose anchor line cannot be written discards the new key and names the one its entry records", async () => {
  await writeFile(path.join(directory, "audit"), "a file where the directory should be")

  const reset = runAuditRotateKey({ lost: true, anchorLogPath: logPath, environment })

  await reset.catch(() => undefined)

  const entries = await readKeyEntries("audit.signing_key.reset")

  expect(entries).toHaveLength(1)
  await expect(reset).rejects.toThrow(String(entries[0]?.metadata.keyId))
  await expect(stat(keyPath)).rejects.toThrow(/ENOENT/)
  await expect(stat(`${keyPath}.next`)).rejects.toThrow(/ENOENT/)
})
