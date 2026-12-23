import { createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto"
import { mkdir, open, readFile, rename, rm } from "node:fs/promises"
import path from "node:path"

import { syncDirectory } from "@/lib/auditChain/anchorLog"
import { findWorkspaceRoot } from "@/lib/config/workspaceRoot"

// The Ed25519 key that signs audit checkpoints. Its 32-byte seed sits, base64, in the file this
// variable names, read here from `process.env` and never declared in `lib/config/envSchema.ts`
// (`lib/config/__tests__/envSchema.test.ts` fails if it is): the web process validates that schema,
// and the key must never reach it (`openspec/specs/audit-sealing/spec.md`). The ESLint boundary
// `signingKeyBoundary` in `eslint.config.mjs` keeps this module out of everything but the signing
// paths.
export const AUDIT_SIGNING_KEY_FILE_VARIABLE = "REMIT_AUDIT_SIGNING_KEY_FILE"

export const GENERATE_AUDIT_SIGNING_KEY_COMMAND = "pnpm remit:generate-audit-signing-key"

// Under Docker Compose only the `worker` service holds the key, so a signing command run in `app`
// finds the variable unset and is pointed here.
const WORKER_COMMAND = "docker compose exec -w /app/apps/web worker pnpm remit:<command>"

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

// A new key written beside the key file, not yet in its place (`stageAuditSigningKey`).
export type StagedAuditSigningKey = {
  keyPath: string
  stagedPath: string
  key: AuditSigningKey
}

type Environment = Readonly<Record<string, string | undefined>>

export class AuditSigningKeyError extends Error {
  override name = "AuditSigningKeyError"
}

// Every failure names the variable and the command that makes a key, and never the file's content.
export async function loadAuditSigningKey(
  environment: Environment = process.env
): Promise<AuditSigningKey> {
  return readAuditSigningKeyFile(configuredKeyPath(environment))
}

// The first step of replacing the key (`remit:audit rotate-key`): a new seed in `<key file>.next`,
// synced, while the key file itself is untouched. The caller anchors the change first and moves the
// staged file into place only after (`installAuditSigningKey`), so a run that stops in between
// leaves the old key in place. A staged file a stopped run left behind is replaced, even one an
// anchored line already endorsed because that run failed to move it into place. Losing it is
// harmless: endorsing a key retires none, so the key file's key that endorsed it stays trusted. A
// key a `key_reset` line introduced is replaced the same way: what it signed verifies by its stored
// public key, and the re-run introduces another.
export async function stageAuditSigningKey(
  environment: Environment = process.env
): Promise<StagedAuditSigningKey> {
  const keyPath = configuredKeyPath(environment)
  const stagedPath = `${keyPath}.next`
  const seed = randomBytes(SEED_BYTES)

  await mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 })
  await rm(stagedPath, { force: true })
  await writeSeedFile(stagedPath, seed)

  return { keyPath, stagedPath, key: createAuditSigningKey(seed) }
}

// Replaces the key file with the staged one in one rename on the same filesystem, so the file holds
// either key whole and never a mix. The old seed is gone afterwards: verification needs only public
// keys, and keeping the private half would only keep it exposed.
export async function installAuditSigningKey(staged: StagedAuditSigningKey): Promise<void> {
  await rename(staged.stagedPath, staged.keyPath)
  await syncDirectory(path.dirname(staged.keyPath))
}

export async function discardStagedAuditSigningKey(staged: StagedAuditSigningKey): Promise<void> {
  await rm(staged.stagedPath, { force: true })
}

// `remit:audit rotate-key --lost` replaces a key only when none can be read: a key file that is
// missing, or that holds no seed. A key that still reads must be rotated, so its successor is
// endorsed. A file that cannot be read for another reason, such as its permissions, may still hold
// the key, so it is refused rather than replaced.
export async function assertAuditSigningKeyLost(
  environment: Environment = process.env
): Promise<void> {
  const keyPath = configuredKeyPath(environment)
  let contents: string

  try {
    contents = await readFile(keyPath, "utf8")
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return

    throw new AuditSigningKeyError(
      `The audit signing key file ${keyPath} cannot be read (${errorCode(error)}), and may still hold the key. Make it readable and rotate it with \`pnpm remit:audit rotate-key\`, or remove it if the key is lost.`
    )
  }

  if (parseSeed(contents)) {
    throw new AuditSigningKeyError(
      `The audit signing key file ${keyPath} still holds a key. Rotate it with \`pnpm remit:audit rotate-key\`, which has the old key endorse the new one.`
    )
  }
}

// A relative path names a file under the workspace root, as `REMIT_DATA_DIR` does in
// `lib/config/env.ts`: the worker and the commands run from `apps/web` or `apps/worker`, the `.env`
// that names the file sits at the root.
export function resolveAuditSigningKeyPath(configuredPath: string): string {
  return path.resolve(findWorkspaceRoot(), configuredPath)
}

// Writes a new seed to a file only its owner can read, in a directory only its owner can enter. An
// existing file is never overwritten: a replaced key would sign checkpoints no earlier key endorsed,
// so replacing one is `remit:audit rotate-key`'s job.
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
        `${keyPath} already exists and is never overwritten: a new key signs checkpoints the old one never endorsed. Keep it, or replace it with \`pnpm remit:audit rotate-key\`, which has the old key endorse the new one.`
      )
    }

    return { path: keyPath, created: false, key: await readAuditSigningKeyFile(keyPath) }
  }

  await writeSeed(handle, seed)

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
    throw new AuditSigningKeyError(
      `The audit signing key file ${keyPath}, named by ${AUDIT_SIGNING_KEY_FILE_VARIABLE}, cannot be read (${errorCode(error)}). Create one with \`${GENERATE_AUDIT_SIGNING_KEY_COMMAND} --output <file>\`.`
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

function configuredKeyPath(environment: Environment): string {
  const configuredPath = environment[AUDIT_SIGNING_KEY_FILE_VARIABLE]?.trim()

  if (!configuredPath) {
    throw new AuditSigningKeyError(
      `${AUDIT_SIGNING_KEY_FILE_VARIABLE} is not set. Under Docker Compose only the worker holds the audit signing key: run the command there with \`${WORKER_COMMAND}\`. Otherwise point the variable at the key file, or create one with \`${GENERATE_AUDIT_SIGNING_KEY_COMMAND} --output <file>\`.`
    )
  }

  return resolveAuditSigningKeyPath(configuredPath)
}

async function writeSeedFile(filePath: string, seed: Buffer): Promise<void> {
  await writeSeed(await open(filePath, "wx", 0o600), seed)
}

async function writeSeed(handle: Awaited<ReturnType<typeof open>>, seed: Buffer): Promise<void> {
  try {
    await handle.writeFile(`${seed.toString("base64")}\n`, "utf8")
    await handle.sync()
  } finally {
    await handle.close()
  }
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : "unknown"
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code
}
