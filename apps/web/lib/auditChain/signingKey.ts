import { createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto"
import { mkdir, open, readFile } from "node:fs/promises"
import path from "node:path"

import { findWorkspaceRoot } from "@/lib/config/workspaceRoot"

// The Ed25519 key that signs audit checkpoints. Its 32-byte seed sits, base64, in the file this
// variable names, read here from `process.env` and never declared in `lib/config/envSchema.ts`
// (`lib/config/__tests__/envSchema.test.ts` fails if it is): the web process validates that schema,
// and the key must never reach it (`openspec/specs/audit-sealing/spec.md`). The ESLint boundary
// `signingKeyBoundary` in `eslint.config.mjs` keeps this module out of everything but the signing
// paths.
export const AUDIT_SIGNING_KEY_FILE_VARIABLE = "REMIT_AUDIT_SIGNING_KEY_FILE"

export const GENERATE_AUDIT_SIGNING_KEY_COMMAND = "pnpm remit:generate-audit-signing-key"

const SEED_BYTES = 32

// The fixed DER header of a PKCS #8 Ed25519 private key; the 32-byte seed follows it.
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")

// The raw public key and a signer. The private key stays inside the closure, so nothing that holds
// this object can log, serialize or store it.
export type AuditSigningKey = {
  publicKey: Buffer
  sign: (message: Buffer) => Buffer
}

export type AuditSigningKeyFile = {
  path: string
  created: boolean
  key: AuditSigningKey
}

export class AuditSigningKeyError extends Error {
  override name = "AuditSigningKeyError"
}

// Every failure names the variable and the command that makes a key, and never the file's content.
export async function loadAuditSigningKey(
  environment: Readonly<Record<string, string | undefined>> = process.env
): Promise<AuditSigningKey> {
  const configuredPath = environment[AUDIT_SIGNING_KEY_FILE_VARIABLE]?.trim()

  if (!configuredPath) {
    throw new AuditSigningKeyError(
      `${AUDIT_SIGNING_KEY_FILE_VARIABLE} is not set. Point it at the audit signing key file, or create one with \`${GENERATE_AUDIT_SIGNING_KEY_COMMAND} --output <file>\`.`
    )
  }

  return readAuditSigningKeyFile(resolveAuditSigningKeyPath(configuredPath))
}

// A relative path names a file under the workspace root, as `REMIT_DATA_DIR` does in
// `lib/config/env.ts`: the worker and the commands run from `apps/web` or `apps/worker`, the `.env`
// that names the file sits at the root.
export function resolveAuditSigningKeyPath(configuredPath: string): string {
  return path.resolve(findWorkspaceRoot(), configuredPath)
}

// Writes a new seed to a file only its owner can read, in a directory only its owner can enter. An
// existing file is never overwritten: a replaced key would sign checkpoints no earlier key endorsed.
// With `keepExisting`, an existing file is read and returned instead, so setup can run again.
export async function createAuditSigningKeyFile(
  configuredPath: string,
  { keepExisting }: { keepExisting: boolean }
): Promise<AuditSigningKeyFile> {
  const keyPath = resolveAuditSigningKeyPath(configuredPath)
  const seed = randomBytes(SEED_BYTES)

  await mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 })

  let handle: Awaited<ReturnType<typeof open>>

  try {
    handle = await open(keyPath, "wx", 0o600)
  } catch (error) {
    if (!isErrorCode(error, "EEXIST")) throw error

    if (!keepExisting) {
      throw new AuditSigningKeyError(
        `${keyPath} already exists and is never overwritten. Keep it, or move it aside first: a new key signs checkpoints the old one never endorsed.`
      )
    }

    return { path: keyPath, created: false, key: await readAuditSigningKeyFile(keyPath) }
  }

  try {
    await handle.writeFile(`${seed.toString("base64")}\n`, "utf8")
    await handle.sync()
  } finally {
    await handle.close()
  }

  return { path: keyPath, created: true, key: createAuditSigningKey(seed) }
}

export function createAuditSigningKey(seed: Buffer): AuditSigningKey {
  if (seed.length !== SEED_BYTES) throw new RangeError("An Ed25519 seed must be 32 bytes")

  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: "der",
    type: "pkcs8"
  })
  const { x } = createPublicKey(privateKey).export({ format: "jwk" })

  if (!x) throw new Error("The Ed25519 key exported no public key")

  return {
    publicKey: Buffer.from(x, "base64url"),
    sign: (message) => sign(null, message, privateKey)
  }
}

async function readAuditSigningKeyFile(keyPath: string): Promise<AuditSigningKey> {
  let contents: string

  try {
    contents = await readFile(keyPath, "utf8")
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "unknown"

    throw new AuditSigningKeyError(
      `The audit signing key file ${keyPath}, named by ${AUDIT_SIGNING_KEY_FILE_VARIABLE}, cannot be read (${code}). Create one with \`${GENERATE_AUDIT_SIGNING_KEY_COMMAND} --output <file>\`.`
    )
  }

  const seed = parseSeed(contents)

  if (!seed) {
    throw new AuditSigningKeyError(
      `The audit signing key file ${keyPath}, named by ${AUDIT_SIGNING_KEY_FILE_VARIABLE}, does not hold a base64-encoded 32-byte seed. Create one with \`${GENERATE_AUDIT_SIGNING_KEY_COMMAND} --output <file>\`.`
    )
  }

  return createAuditSigningKey(seed)
}

// The round trip is the check: `Buffer.from` drops malformed base64 silently, so a damaged file
// could still decode to 32 bytes of a different key.
function parseSeed(contents: string): Buffer | null {
  const text = contents.trim()
  const seed = Buffer.from(text, "base64")

  return seed.length === SEED_BYTES && seed.toString("base64") === text ? seed : null
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code
}
