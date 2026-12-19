import { AuditSigningKeyError, loadAuditSigningKey } from "@/lib/auditChain/signingKey"

import {
  type AnchorSource,
  type CheckpointEntry,
  type CheckpointHead,
  type CheckpointSigner,
  readAnchorLogHead,
  verifyCheckpointSignature,
  type VerifyFinding
} from "@/features/auditChain/services"

import { RestoreCliError } from "./errors"
import { readArchiveCheckpoint, type RestoreManifest } from "./manifestSchema"

// The archive's anchor as restore found it before applying anything (design "Restore ordering",
// step 1). `keyKnown` is whether the anchor log has seen the key that signed it, null for an archive
// that carries no checkpoint.
export type ArchiveAnchor = {
  checkpoint: CheckpointEntry | null
  keyKnown: boolean | null
}

export type RestoredChainCheck =
  { verified: true } | { verified: false; findingCodes: readonly string[] }

// Fails closed: an archive whose checkpoint does not verify under the key it names is refused before
// anything is applied. One signed by a key the anchor log never saw is restored and flagged: an
// instance moved to a new host starts with an empty log, so it is not proof of a forgery.
export function checkArchiveAnchor(
  manifest: RestoreManifest,
  anchorLogText: string | null
): ArchiveAnchor {
  const checkpoint = readArchiveCheckpoint(manifest)

  if (!checkpoint) return { checkpoint: null, keyKnown: null }

  if (!verifyCheckpointSignature(checkpoint.body, checkpoint.public_key, checkpoint.signature)) {
    throw new RestoreCliError(
      "Refusing restore: the archive's audit checkpoint does not verify under the key it names. The archive may have been tampered with.",
      "archive-checkpoint-signature-invalid"
    )
  }

  return {
    checkpoint,
    keyKnown: readAnchorLogHead(anchorLogText).keyIds.has(checkpoint.body.key_id)
  }
}

export function describeArchiveAnchor(anchor: ArchiveAnchor): string | null {
  if (!anchor.checkpoint) {
    return "The archive carries no audit checkpoint, so the restored audit log is checked against nothing outside it."
  }

  if (!anchor.keyKnown) {
    return "The archive's audit checkpoint is signed by a key this instance's anchor log has never seen."
  }

  return null
}

// What the anchor log knows when the restore forks it: read once the restore holds the sealer's
// lock, so no checkpoint can be added after it.
export function readSupersededCheckpoint(anchorLogText: string | null): CheckpointHead | null {
  const latest = readAnchorLogHead(anchorLogText).latest

  return latest ? toCheckpointHead(latest.streams.audit) : null
}

export function toCheckpointHead(audit: { seal_no: string; chain_hash: string }): CheckpointHead {
  return { seal_no: audit.seal_no, chain_hash: audit.chain_hash }
}

// The archive's checkpoint is the only anchor: the instance's own log holds checkpoints of the
// timeline this restore replaces, which no `fork` line explains yet. An archive with no checkpoint
// still has its chain recomputed, and its `anchor_unanchored` finding alone does not stop the
// restore.
export function restoredChainAnchors(
  archivePath: string,
  checkpoint: CheckpointEntry | null
): AnchorSource[] {
  return [
    checkpoint
      ? { kind: "archive", name: archivePath, checkpoint }
      : { kind: "unanchored_archive", name: archivePath }
  ]
}

export function judgeRestoredChain(findings: readonly VerifyFinding[]): RestoredChainCheck {
  const failures = findings.filter(
    (finding) => finding.severity !== "warning" && finding.code !== "anchor_unanchored"
  )

  if (failures.length === 0) return { verified: true }

  return { verified: false, findingCodes: [...new Set(failures.map((finding) => finding.code))] }
}

// A restore signs the `fork` line it appends, so a run that cannot sign is refused before it changes
// anything: one that went on would leave a rolled-back database no line explains.
export async function loadRestoreSigner(): Promise<CheckpointSigner> {
  try {
    return await loadAuditSigningKey()
  } catch (error) {
    if (!(error instanceof AuditSigningKeyError)) throw error

    throw new RestoreCliError(
      `Refusing restore: a restore signs a fork line into the audit anchor log, and no signing key is readable here. ${error.message}`,
      "audit-signing-key-unreadable",
      false
    )
  }
}
