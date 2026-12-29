import chalk from "chalk"

import { type VerifyFinding, type VerifyFindingCode } from "@/features/auditChain/services"

import { type AuditAdoptReport } from "./runAdopt"
import { type AuditRotateKeyReport } from "./runRotateKey"
import { type AuditVerifyCheckpoint, type AuditVerifyReport } from "./runVerify"

const FINDING_TEXT: Record<VerifyFindingCode, string> = {
  row_edited: "An audit row no longer matches the hash it was sealed with.",
  row_deleted: "A sealed audit row is gone.",
  row_late: "A row was sealed after a seal that should have held it (completeness invariant).",
  row_unsealed_below_watermark: "A row below the sealed watermark has no seal and never will.",
  seal_missing: "Seals are missing from the chain.",
  seal_rows_mismatch: "A seal's records no longer match its count, range or digest.",
  seal_chain_mismatch: "A seal's chain hash does not follow from the seal before it.",
  seal_epoch_regressed: "A seal's epoch is lower than the seal before it.",
  sealed_rows_orphaned: "Sealed-row records name a seal that is gone.",
  checkpoint_missing: "A checkpoint is missing from the database.",
  checkpoint_signature_invalid: "A stored checkpoint's signature does not verify.",
  checkpoint_key_missing: "A stored checkpoint names a signing key the database does not hold.",
  checkpoint_key_untrusted: "A stored checkpoint is signed by a key the anchor log never trusted.",
  checkpoint_seal_absent: "A checkpoint names a seal that is gone: the chain was truncated.",
  checkpoint_seal_mismatch: "A checkpoint's seal was rewritten.",
  checkpoint_row_count_mismatch: "A checkpoint counts a different number of sealed rows.",
  checkpoint_instance_mismatch: "A checkpoint belongs to another chain.",
  database_rolled_back:
    "The anchor log holds a newer checkpoint and no fork line explains it: the database was rolled back outside remit:restore.",
  anchor_log_broken: "An anchor line does not name the line before it.",
  anchor_signature_invalid: "An anchor line's signature does not verify.",
  anchor_key_unendorsed:
    "The signing key changed with neither a checkpoint of the old key endorsing it nor a key_reset line.",
  anchor_key_missing: "An anchored key is not in audit_signing_keys.",
  encoding_version_unknown: "A row was sealed under an encoding version this build does not know.",
  anchor_log_missing: "The database holds checkpoints but this anchor holds no line.",
  anchor_log_torn: "The anchor ends in an incomplete line.",
  anchor_unanchored: "This archive carries no checkpoint to verify against.",
  anchor_unreadable:
    "This --anchor cannot be read: it is missing or unreadable, or an archive that has a format version this build does not read, does not decrypt with REMIT_ENCRYPTION_KEY or fails its checksums. Nothing else was checked.",
  sealer_stalled: "Audit rows have waited more than five minutes to be sealed.",
  row_unencodable: "An unsealed row cannot be encoded, so the sealer stops at it.",
  anchor_key_reset: "The signing key was reset by a key_reset line.",
  anchor_forked: "A fork line explains anchored checkpoints a restore superseded.",
  checkpoint_not_taken: "No checkpoint was taken after this run."
}

const OUTCOME_TEXT: Record<AuditVerifyReport["outcome"], string> = {
  verified: chalk.green("verified"),
  tampering: chalk.red("tampering found"),
  unverifiable: chalk.yellow("could not verify")
}

const CHECKPOINT_REASON_TEXT: Record<
  Extract<AuditVerifyCheckpoint, { taken: false }>["reason"],
  string
> = {
  not_verified: "not taken: the run did not verify",
  no_seal: "not taken: nothing is sealed yet",
  busy: "not taken: another holder kept the sealer's lock",
  no_signing_key:
    "not taken: no signing key is readable here; run it in the worker container, which holds REMIT_AUDIT_SIGNING_KEY_FILE"
}

export function formatAuditVerifyReport(report: AuditVerifyReport): string {
  const { checked } = report
  const scope = report.since ? `the seals after seal ${report.since.sealNo}` : "every seal"

  return [
    `Audit chain: ${OUTCOME_TEXT[report.outcome]}`,
    `Checked ${scope}: ${checked.seals} seals, ${checked.rows} rows; ${checked.checkpoints} checkpoints; ${checked.anchorLines} anchor lines.`,
    report.head
      ? `Head: seal ${report.head.sealNo}, last seq ${report.head.lastSeq ?? "none"}, chain hash ${report.head.chainHash}`
      : "Head: nothing is sealed yet.",
    `Checkpoint: ${formatCheckpoint(report.checkpoint)}`,
    ...(report.findings.length > 0
      ? ["Findings:", ...report.findings.map(formatFinding)]
      : ["Findings: none"])
  ].join("\n")
}

const RESTART_WORKER =
  "Restart the worker so it signs with the new key: it reads the key only when it starts."

const ADOPT_OUTCOME_TEXT: Record<Exclude<AuditAdoptReport["outcome"], "adopted">, string> = {
  not_verified: "Nothing adopted: the chain did not verify.",
  not_moved:
    "Nothing adopted: the horizon is not below the last seal, so the database has not moved to another cluster.",
  busy: "Nothing adopted: another holder kept the sealer's lock, which only a restore does for long."
}

export function formatAuditAdoptReport(report: AuditAdoptReport): string {
  const verification = formatAuditVerifyReport(report.verify)

  if (report.outcome !== "adopted") {
    return [verification, "", ADOPT_OUTCOME_TEXT[report.outcome]].join("\n")
  }

  const { adoption } = report

  return [
    verification,
    "",
    `Adopted: epoch ${adoption.epoch} starts at seal ${adoption.sealNo}, ${adoption.seals} seals holding ${adoption.rows} rows.`,
    `Epoch checkpoint: ${formatCheckpoint(report.checkpoint)}`
  ].join("\n")
}

export function formatAuditRotateKeyReport(report: AuditRotateKeyReport): string {
  switch (report.outcome) {
    case "rotated":
      return [
        `Signing key rotated: key ${report.keyId} replaces key ${report.previousKeyId}, which endorsed it in checkpoint ${report.checkpointNo}.`,
        RESTART_WORKER
      ].join("\n")
    case "reset":
      return [
        `Signing key reset: key ${report.keyId} replaces a lost key, introduced by a key_reset line that verify reports as a warning.`,
        `Checkpoint: ${formatCheckpoint(report.checkpoint)}`,
        RESTART_WORKER
      ].join("\n")
    case "busy":
      return "Signing key not rotated: another holder kept the sealer's lock. Nothing changed."
    case "no_seal":
      return "Signing key not rotated: nothing is sealed yet, so no checkpoint can endorse a new key. Nothing changed."
  }
}

function formatCheckpoint(checkpoint: AuditVerifyCheckpoint): string {
  return checkpoint.taken
    ? `taken, number ${checkpoint.checkpointNo}`
    : CHECKPOINT_REASON_TEXT[checkpoint.reason]
}

function formatFinding(finding: VerifyFinding): string {
  const where = [
    finding.seq === null ? null : `seq ${finding.seq}`,
    finding.sealNo === null ? null : `seal ${finding.sealNo}`,
    finding.checkpointNo === null ? null : `checkpoint ${finding.checkpointNo}`,
    finding.anchor === null
      ? null
      : `${finding.anchor}${finding.line === null ? "" : `:${finding.line}`}`,
    finding.count === null ? null : `count ${finding.count}`
  ].filter((part) => part !== null)

  return `  [${finding.severity}] ${finding.code} (${where.join(", ") || "instance"}): ${FINDING_TEXT[finding.code]}`
}
