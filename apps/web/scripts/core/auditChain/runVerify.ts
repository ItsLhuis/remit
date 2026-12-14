import { type AuditInsertExecutor } from "@/lib/audit/drizzleInsert"

import {
  type AuditChainVerification,
  takeForcedAuditCheckpoint,
  verifyAuditChain
} from "@/features/auditChain/server"
import {
  type CheckpointSigner,
  createFinding,
  type VerifyFinding,
  verifyExitCode
} from "@/features/auditChain/services"

import { writeOperationalAudit } from "../audit/operationalAudit"

import { loadAnchorSources } from "./anchorSources"
import { type AuditVerifyOptions } from "./args"

type Schema = typeof import("@/database/schema")

export type AuditVerifyCheckpoint =
  | { taken: true; checkpointNo: string }
  | { taken: false; reason: "not_verified" | "no_seal" | "busy" | "no_signing_key" }

// The JSON `--json` prints (`apps/web/scripts/README.md`, "Audit verification").
export type AuditVerifyReport = AuditChainVerification & {
  exitCode: number
  checkpoint: AuditVerifyCheckpoint
}

export type RunAuditVerifyInput = {
  database: AuditInsertExecutor
  schema: Schema
  options: AuditVerifyOptions
  anchorLogPath: string
  encryptionKey: Buffer
  currentAppVersion: string
  // Rejects when no key is readable; verifying needs none, only the checkpoint after it does.
  loadSigner: () => Promise<CheckpointSigner>
}

const VERIFY_ACTOR = { type: "host_cli", command: "remit:audit" } as const

// Verifies the chain, then takes a checkpoint only when nothing contradicts it or was left
// unchecked: a checkpoint signs the head as it stands, and signing a truncated or rewritten head
// would anchor what verification just found. A run with no readable key still verifies, and says
// that it took no checkpoint, so a copy checked away from the worker can still pass. Every run is
// audited as `host_cli`, after the checkpoint, so the entry names it.
export async function runAuditVerify(input: RunAuditVerifyInput): Promise<AuditVerifyReport> {
  const verification = await verifyAuditChain({
    since: input.options.since,
    loadAnchors: () =>
      loadAnchorSources({
        logPath: input.anchorLogPath,
        anchorPaths: input.options.anchors,
        encryptionKey: input.encryptionKey,
        currentAppVersion: input.currentAppVersion
      })
  })
  const checkpoint =
    verification.outcome === "verified"
      ? await takeVerifiedCheckpoint(input)
      : ({ taken: false, reason: "not_verified" } as const)
  const findings = [...verification.findings, ...checkpointFindings(checkpoint)]

  await writeOperationalAudit({
    database: input.database,
    schema: input.schema,
    event: "audit.verify.completed",
    entry: {
      actor: VERIFY_ACTOR,
      metadata: {
        outcome: verification.outcome,
        since: verification.since !== null,
        sealsChecked: verification.checked.seals,
        rowsChecked: verification.checked.rows,
        findingCodes: [...new Set(findings.map((finding) => finding.code))],
        checkpointNo: checkpoint.taken ? checkpoint.checkpointNo : null
      }
    }
  })

  return {
    ...verification,
    findings,
    exitCode: verifyExitCode(verification.outcome),
    checkpoint
  }
}

async function takeVerifiedCheckpoint(input: RunAuditVerifyInput): Promise<AuditVerifyCheckpoint> {
  let signer: CheckpointSigner

  try {
    signer = await input.loadSigner()
  } catch {
    return { taken: false, reason: "no_signing_key" }
  }

  const result = await takeForcedAuditCheckpoint(signer, { logPath: input.anchorLogPath })

  switch (result.status) {
    case "taken":
      return { taken: true, checkpointNo: result.checkpointNo }
    case "busy":
      return { taken: false, reason: "busy" }
    case "not_due":
      return { taken: false, reason: "no_seal" }
  }
}

function checkpointFindings(checkpoint: AuditVerifyCheckpoint): VerifyFinding[] {
  if (checkpoint.taken) return []
  if (checkpoint.reason === "busy" || checkpoint.reason === "no_signing_key") {
    return [createFinding("checkpoint_not_taken")]
  }

  return []
}
