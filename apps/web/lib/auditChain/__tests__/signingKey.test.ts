import { createPublicKey, verify } from "node:crypto"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "vitest"

import { findWorkspaceRoot } from "@/lib/config/workspaceRoot"

import {
  assertAuditSigningKeyLost,
  AUDIT_SIGNING_KEY_FILE_VARIABLE,
  AuditSigningKeyError,
  createAuditSigningKeyFile,
  discardStagedAuditSigningKey,
  installAuditSigningKey,
  loadAuditSigningKey,
  resolveAuditSigningKeyPath,
  stageAuditSigningKey
} from "../signingKey"

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "remit-signing-key-"))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe("audit signing key", () => {
  test("it should load the key the file holds and sign with it", async () => {
    const keyPath = path.join(directory, "secrets", "audit-signing.key")
    const created = await createAuditSigningKeyFile(keyPath, { keepExisting: false })
    const message = Buffer.from("checkpoint")

    const loaded = await loadAuditSigningKey({ [AUDIT_SIGNING_KEY_FILE_VARIABLE]: keyPath })

    expect(created.created).toBe(true)
    expect(loaded.publicKey.equals(created.key.publicKey)).toBe(true)
    expect(verify(null, message, toPublicKey(loaded.publicKey), loaded.sign(message))).toBe(true)
  })

  test("it should refuse to start without the variable, naming it and the command", async () => {
    const refusal = loadAuditSigningKey({})

    await expect(refusal).rejects.toThrow(AuditSigningKeyError)
    await expect(refusal).rejects.toThrow(
      /REMIT_AUDIT_SIGNING_KEY_FILE.*pnpm remit:generate-audit-signing-key/
    )
  })

  // On Docker Desktop, `docker compose up` with no file at the secret's host path creates a directory
  // there and mounts it, so this is what the worker reads at start, and refuses
  // (docs/operations/UPGRADE.md).
  test("it should refuse a directory where the key file belongs, naming it", async () => {
    const refusal = loadAuditSigningKey({ [AUDIT_SIGNING_KEY_FILE_VARIABLE]: directory })

    await expect(refusal).rejects.toThrow(AuditSigningKeyError)
    await expect(refusal).rejects.toThrow(/cannot be read \(EISDIR\)/)
  })

  // Under Compose only the worker holds the key, so a signing command run in `app` lands here.
  test("it should name the worker command when the variable is not set", async () => {
    await expect(loadAuditSigningKey({})).rejects.toThrow(
      "docker compose exec -w /app/apps/web worker pnpm remit:<command>"
    )
    await expect(assertAuditSigningKeyLost({})).rejects.toThrow(
      "docker compose exec -w /app/apps/web worker pnpm remit:<command>"
    )
  })

  test("it should refuse a file it cannot read, naming the variable and the command", async () => {
    const refusal = loadAuditSigningKey({
      [AUDIT_SIGNING_KEY_FILE_VARIABLE]: path.join(directory, "missing.key")
    })

    await expect(refusal).rejects.toThrow(
      /cannot be read.*REMIT_AUDIT_SIGNING_KEY_FILE|REMIT_AUDIT_SIGNING_KEY_FILE.*cannot be read/
    )
    await expect(refusal).rejects.toThrow(/pnpm remit:generate-audit-signing-key/)
  })

  test("it should refuse a file that is not a base64 32-byte seed, never repeating its content", async () => {
    const keyPath = path.join(directory, "audit-signing.key")
    const malformed = [
      Buffer.alloc(31, 7).toString("base64"),
      `${Buffer.alloc(32, 7).toString("base64")}!`,
      "not a key"
    ]

    for (const content of malformed) {
      await writeFile(keyPath, content)

      const error: unknown = await loadAuditSigningKey({
        [AUDIT_SIGNING_KEY_FILE_VARIABLE]: keyPath
      }).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(AuditSigningKeyError)
      expect(String(error)).not.toContain(content)
    }
  })

  test("it should never overwrite an existing key file, and keep it when asked to", async () => {
    const keyPath = path.join(directory, "audit-signing.key")
    const first = await createAuditSigningKeyFile(keyPath, { keepExisting: false })
    const contents = await readFile(keyPath, "utf8")

    await expect(createAuditSigningKeyFile(keyPath, { keepExisting: false })).rejects.toThrow(
      AuditSigningKeyError
    )
    const kept = await createAuditSigningKeyFile(keyPath, { keepExisting: true })

    expect(await readFile(keyPath, "utf8")).toBe(contents)
    expect(kept.created).toBe(false)
    expect(kept.key.publicKey.equals(first.key.publicKey)).toBe(true)
  })

  // POSIX permission bits do not exist on NTFS, so this holds only where the worker runs.
  // `remit:generate-audit-signing-key` writes its file through `createAuditSigningKeyFile`.
  test.skipIf(process.platform === "win32")(
    "it should write the key readable by its owner only, in a directory only its owner enters",
    async () => {
      const keyPath = path.join(directory, "secrets", "audit-signing.key")

      await createAuditSigningKeyFile(keyPath, { keepExisting: false })

      expect((await stat(path.dirname(keyPath))).mode & 0o777).toBe(0o700)
      expect((await stat(keyPath)).mode & 0o777).toBe(0o600)
    }
  )

  test("it should resolve a relative key path against the workspace root", () => {
    expect(resolveAuditSigningKeyPath("secrets/audit-signing.key")).toBe(
      path.join(findWorkspaceRoot(), "secrets", "audit-signing.key")
    )
  })
})

describe("replacing the audit signing key", () => {
  test("it should stage a new key beside the file, leave the old one until installed, then replace it", async () => {
    const keyPath = path.join(directory, "audit-signing.key")
    const environment = { [AUDIT_SIGNING_KEY_FILE_VARIABLE]: keyPath }
    const old = await createAuditSigningKeyFile(keyPath, { keepExisting: false })

    const staged = await stageAuditSigningKey(environment)
    const beforeInstall = await loadAuditSigningKey(environment)

    await installAuditSigningKey(staged)

    expect(staged.stagedPath).toBe(`${keyPath}.next`)
    expect(beforeInstall.publicKey.equals(old.key.publicKey)).toBe(true)
    expect((await loadAuditSigningKey(environment)).publicKey.equals(staged.key.publicKey)).toBe(
      true
    )
    await expect(stat(staged.stagedPath)).rejects.toThrow(/ENOENT/)
  })

  test("it should replace a staged key a stopped run left, and discard one on request", async () => {
    const keyPath = path.join(directory, "audit-signing.key")
    const environment = { [AUDIT_SIGNING_KEY_FILE_VARIABLE]: keyPath }

    await writeFile(`${keyPath}.next`, "left behind\n")

    const staged = await stageAuditSigningKey(environment)
    const stagedText = await readFile(staged.stagedPath, "utf8")

    await discardStagedAuditSigningKey(staged)

    expect(Buffer.from(stagedText.trim(), "base64")).toHaveLength(32)
    await expect(stat(staged.stagedPath)).rejects.toThrow(/ENOENT/)
  })

  test("it should take a key as lost only when the file is missing or holds no seed", async () => {
    const keyPath = path.join(directory, "audit-signing.key")
    const environment = { [AUDIT_SIGNING_KEY_FILE_VARIABLE]: keyPath }

    await expect(assertAuditSigningKeyLost(environment)).resolves.toBeUndefined()

    await writeFile(keyPath, "damaged\n")
    await expect(assertAuditSigningKeyLost(environment)).resolves.toBeUndefined()

    await rm(keyPath)
    await createAuditSigningKeyFile(keyPath, { keepExisting: false })
    await expect(assertAuditSigningKeyLost(environment)).rejects.toThrow(
      /still holds a key.*pnpm remit:audit rotate-key/
    )
  })

  test("it should refuse to take a key file it cannot read as lost", async () => {
    const environment = { [AUDIT_SIGNING_KEY_FILE_VARIABLE]: directory }

    await expect(assertAuditSigningKeyLost(environment)).rejects.toThrow(
      /cannot be read \(EISDIR\), and may still hold the key/
    )
  })
})

function toPublicKey(rawPublicKey: Buffer) {
  return createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: rawPublicKey.toString("base64url") },
    format: "jwk"
  })
}
