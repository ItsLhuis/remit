import {
  type AdoptionActor,
  adoptAuditEpoch,
  type AuditEpochAdoption,
  takeForcedAuditCheckpoint
} from "@/features/auditChain/server"
import { type CheckpointSigner } from "@/features/auditChain/services"

import {
  type AuditVerifyCheckpoint,
  type AuditVerifyReport,
  describeCheckpoint,
  runAuditVerify,
  type RunAuditVerifyInput
} from "./runVerify"

const ADOPT_ACTOR: AdoptionActor = { type: "host_cli", command: "remit:audit" }

// Nothing adopted, for a reason other than tampering: the chain could not be verified, the sealer
// is not stopped behind a moved horizon, or a restore kept the chain's lock.
const NOT_ADOPTED = 2

export type AuditAdoptReport =
  | {
      outcome: "adopted"
      exitCode: number
      verify: AuditVerifyReport
      adoption: Extract<AuditEpochAdoption, { status: "adopted" }>
      checkpoint: AuditVerifyCheckpoint
    }
  | { outcome: "not_verified" | "not_moved" | "busy"; exitCode: number; verify: AuditVerifyReport }

export type RunAuditAdoptInput = Omit<RunAuditVerifyInput, "options" | "loadSigner"> & {
  signer: CheckpointSigner
}

// `remit:audit adopt` (`openspec/specs/audit-chain-operations/spec.md`): a full verification first,
// audited and checkpointed as any verify run is, and the new epoch only when it verified, so a chain that was
// tampered with is never carried into an epoch that resets what verification bounds. The key is
// required up front, as both the verification's checkpoint and the new epoch's need it; a run
// that cannot sign must not start an epoch no checkpoint anchors. The checkpoint after it anchors
// the new epoch's first seals, which hold the `audit.chain.adopted` entry.
export async function runAuditAdopt(input: RunAuditAdoptInput): Promise<AuditAdoptReport> {
  const verify = await runAuditVerify({
    ...input,
    options: { since: false, anchors: [], json: false },
    loadSigner: async () => input.signer
  })

  if (verify.outcome !== "verified") {
    return { outcome: "not_verified", exitCode: verify.exitCode, verify }
  }

  const adoption = await adoptAuditEpoch(ADOPT_ACTOR)

  if (adoption.status !== "adopted") {
    return { outcome: adoption.status, exitCode: NOT_ADOPTED, verify }
  }

  const checkpoint = describeCheckpoint(
    await takeForcedAuditCheckpoint(input.signer, { logPath: input.anchorLogPath })
  )

  return { outcome: "adopted", exitCode: 0, verify, adoption, checkpoint }
}
