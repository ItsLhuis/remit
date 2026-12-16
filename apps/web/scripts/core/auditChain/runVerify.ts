import { type AuditInsertExecutor } from "@/lib/audit/drizzleInsert"
import { type AuditEventMap } from "@/lib/audit/events"

import {
  type AuditChainVerification,
  type AuditCheckpointResult,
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

import { AnchorSourceError, loadAnchorSources } from "./anchorSources"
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

type VerifyEntry = AuditEventMap["audit.verify.completed"]

const VERIFY_ACTOR = { type: "host_cli", command: "remit:audit" } as const

// Verifies the chain, then takes a checkpoint only when nothing contradicts it or was left
// unchecked: a checkpoint signs the head as it stands, and signing a truncated or rewritten head
// would anchor what verification just found. A run with no readable key still verifies, and says
// that it took no checkpoint, so a copy checked away from the worker can still pass. Every run is
// audited as `host_cli`, after the checkpoint, so the entry names it.
export async function runAuditVerify(input: RunAuditVerifyInput): Promise<AuditVerifyReport> {
  let verification: AuditChainVerification

  try {
    verification = await verifyAnchoredChain(input)
  } catch (error) {
    // A run that fails while reading is audited too, as far as the database still takes a write:
    // a failed entry write must not replace the error that stopped the run, so it is dropped.
    await writeVerifyEntry(input, {
      outcome: "failed",
      since: input.options.since,
      sealsChecked: 0,
      rowsChecked: 0,
      findingCodes: [],
      checkpointNo: null
    }).catch(() => undefined)

    throw error
  }

  const checkpoint =
    verification.outcome === "verified"
      ? await takeVerifiedCheckpoint(input)
      : ({ taken: false, reason: "not_verified" } as const)
  const findings = [...verification.findings, ...checkpointFindings(checkpoint)]

  await writeVerifyEntry(input, {
    outcome: verification.outcome,
    since: verification.since !== null,
    sealsChecked: verification.checked.seals,
    rowsChecked: verification.checked.rows,
    findingCodes: [...new Set(findings.map((finding) => finding.code))],
    checkpointNo: checkpoint.taken ? checkpoint.checkpointNo : null
  })

  return {
    ...verification,
    findings,
    exitCode: verifyExitCode(verification.outcome),
    checkpoint
  }
}

// An `--anchor` that cannot be read stops the run before the chain is read: what the operator
// asked to compare against cannot be compared, so the run reports it as unverifiable, by path.
async function verifyAnchoredChain(input: RunAuditVerifyInput): Promise<AuditChainVerification> {
  try {
    return await verifyAuditChain({
      since: input.options.since,
      loadAnchors: () =>
        loadAnchorSources({
          logPath: input.anchorLogPath,
          anchorPaths: input.options.anchors,
          encryptionKey: input.encryptionKey,
          currentAppVersion: input.currentAppVersion
        })
    })
  } catch (error) {
    if (!(error instanceof AnchorSourceError)) throw error

    return {
      outcome: "unverifiable",
      findings: [createFinding("anchor_unreadable", { anchor: error.source })],
      since: null,
      checked: { seals: 0, rows: 0, checkpoints: 0, anchorLines: 0 },
      head: null
    }
  }
}

async function writeVerifyEntry(input: RunAuditVerifyInput, metadata: VerifyEntry): Promise<void> {
  await writeOperationalAudit({
    database: input.database,
    schema: input.schema,
    event: "audit.verify.completed",
    entry: { actor: VERIFY_ACTOR, metadata }
  })
}

async function takeVerifiedCheckpoint(input: RunAuditVerifyInput): Promise<AuditVerifyCheckpoint> {
  let signer: CheckpointSigner

  try {
    signer = await input.loadSigner()
  } catch {
    return { taken: false, reason: "no_signing_key" }
  }

  return describeCheckpoint(
    await takeForcedAuditCheckpoint(signer, { logPath: input.anchorLogPath })
  )
}

export function describeCheckpoint(result: AuditCheckpointResult): AuditVerifyCheckpoint {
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
