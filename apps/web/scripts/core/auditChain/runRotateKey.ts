import {
  assertAuditSigningKeyLost,
  AuditSigningKeyError,
  discardStagedAuditSigningKey,
  installAuditSigningKey,
  loadAuditSigningKey,
  stageAuditSigningKey,
  type StagedAuditSigningKey
} from "@/lib/auditChain/signingKey"

import {
  anchorAuditKeyReset,
  holdAuditChain,
  type KeyChangeActor,
  takeEndorsingAuditCheckpoint,
  takeForcedAuditCheckpoint
} from "@/features/auditChain/server"
import { computeKeyId } from "@/features/auditChain/services"

import { type AuditVerifyCheckpoint, describeCheckpoint } from "./runVerify"

const ROTATE_ACTOR: KeyChangeActor = { type: "host_cli", command: "remit:audit" }

const NOT_ROTATED = 2

type KeyChangeEvent = "audit.signing_key.reset" | "audit.signing_key.rotated"

export type AuditRotateKeyReport =
  | {
      outcome: "rotated"
      exitCode: number
      keyId: string
      previousKeyId: string
      checkpointNo: string
    }
  | { outcome: "reset"; exitCode: number; keyId: string; checkpoint: AuditVerifyCheckpoint }
  | { outcome: "busy" | "no_seal"; exitCode: number }

export type RunAuditRotateKeyInput = {
  lost: boolean
  anchorLogPath: string
  environment?: Readonly<Record<string, string | undefined>>
}

export class AuditKeyInstallError extends Error {
  override name = "AuditKeyInstallError"
}

export class AuditKeyNotAnchoredError extends Error {
  override name = "AuditKeyNotAnchoredError"
}

// `remit:audit rotate-key [--lost]` (`openspec/specs/audit-chain-operations/spec.md`). Both replace
// the key file only after the change is committed and anchored, so a run that stops before leaves
// the key in place and a clean re-run; the new seed waits beside it (`stageAuditSigningKey`) until
// then. The running worker keeps the key it read at start, which verification still trusts, until
// it restarts.
export async function runAuditRotateKey(
  input: RunAuditRotateKeyInput
): Promise<AuditRotateKeyReport> {
  return input.lost ? resetLostKey(input) : rotateKey(input)
}

// The current key signs a checkpoint naming the new one. A checkpoint needs a seal to sign, so a
// chain with none, or one a restore holds, refuses and leaves everything as it was.
async function rotateKey(input: RunAuditRotateKeyInput): Promise<AuditRotateKeyReport> {
  const current = await loadCurrentKey(input)
  const staged = await stageAuditSigningKey(input.environment)
  const result = await discardOnFailure(staged, "audit.signing_key.rotated", () =>
    takeEndorsingAuditCheckpoint(
      current,
      { publicKey: staged.key.publicKey, actor: ROTATE_ACTOR },
      { logPath: input.anchorLogPath }
    )
  )

  if (result.status !== "taken") {
    await discardStagedAuditSigningKey(staged)

    return {
      outcome: result.status === "busy" ? "busy" : "no_seal",
      exitCode: NOT_ROTATED
    }
  }

  const keyId = computeKeyId(staged.key.publicKey)

  await install(
    staged,
    `The current key endorsed key ${keyId} in checkpoint ${result.checkpointNo}`
  )

  return {
    outcome: "rotated",
    exitCode: 0,
    keyId,
    previousKeyId: computeKeyId(current.publicKey),
    checkpointNo: result.checkpointNo
  }
}

// No key can sign for its successor, so the new key signs a `key_reset` line itself, which
// verification reports as a warning, and then a checkpoint of the head, which it trusts after it.
// The line is written under the sealer's lock, which a restore holds for its whole swap
// (`holdAuditChain`), so a reset never lands in a database being restored; the lock is released
// before the checkpoint, which takes it itself.
async function resetLostKey(input: RunAuditRotateKeyInput): Promise<AuditRotateKeyReport> {
  await assertAuditSigningKeyLost(input.environment)

  const hold = await holdAuditChain()

  if (!hold) return { outcome: "busy", exitCode: NOT_ROTATED }

  let staged: StagedAuditSigningKey

  try {
    staged = await stageAuditSigningKey(input.environment)
    await discardOnFailure(staged, "audit.signing_key.reset", () =>
      anchorAuditKeyReset(staged.key, ROTATE_ACTOR, { logPath: input.anchorLogPath })
    )
  } finally {
    await hold.release()
  }

  const keyId = computeKeyId(staged.key.publicKey)

  await install(staged, `A key_reset line introduced key ${keyId}`)

  const checkpoint = describeCheckpoint(
    await takeForcedAuditCheckpoint(staged.key, { logPath: input.anchorLogPath })
  )

  return { outcome: "reset", exitCode: 0, keyId, checkpoint }
}

async function loadCurrentKey(input: RunAuditRotateKeyInput) {
  try {
    return await loadAuditSigningKey(input.environment)
  } catch (error) {
    if (!(error instanceof AuditSigningKeyError)) throw error

    throw new AuditSigningKeyError(
      `${error.message} If the key is lost, replace it with \`pnpm remit:audit rotate-key --lost\`.`
    )
  }
}

// A staged key that failed to be anchored is trusted by nothing, so it is removed. The key change's
// transaction commits before its line is appended (`checkpointWrites.ts`), so a failed append
// leaves an entry and a public key for a key that never took effect: the error names that key, so
// the operator can tell the entry apart from a change that did.
async function discardOnFailure<Result>(
  staged: StagedAuditSigningKey,
  entryEvent: KeyChangeEvent,
  work: () => Promise<Result>
): Promise<Result> {
  try {
    return await work()
  } catch (error) {
    await discardStagedAuditSigningKey(staged)

    const reason = error instanceof Error ? error.message : String(error)

    throw new AuditKeyNotAnchoredError(
      `${reason} The new key ${computeKeyId(staged.key.publicKey)} was discarded and is not installed. If an ${entryEvent} entry names it, that change was recorded but never anchored: verification never trusts the key, and a re-run records another change.`,
      { cause: error }
    )
  }
}

// Once the change is anchored the staged key is the one verification expects next, so a failed
// move keeps it and names both files: the operator moves it by hand, for instance where the key
// file is a mount the command cannot replace.
async function install(staged: StagedAuditSigningKey, anchored: string): Promise<void> {
  try {
    await installAuditSigningKey(staged)
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "unknown"

    throw new AuditKeyInstallError(
      `${anchored}, but ${staged.keyPath} could not be replaced (${code}). The new key is in ${staged.stagedPath}: move it over ${staged.keyPath}, then restart the worker.`
    )
  }
}
