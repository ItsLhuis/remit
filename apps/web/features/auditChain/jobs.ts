import { loadAuditSigningKey } from "@/lib/auditChain/signingKey"
import { registerJobHandler } from "@/lib/jobs"

import { takeDueAuditCheckpoint } from "./checkpointWrites"
import { runAuditSealingPass } from "./systemWrites"

// Read when the worker loads this module, so a worker with no readable key refuses to start rather
// than seal a chain it can never sign a checkpoint of. The key stays in this module: the sealing
// pass never sees it, and the checkpoint writes (`checkpointWrites.ts`) only receive the signer.
const signingKey = await loadAuditSigningKey()

registerJobHandler("audit.seal.sweep", async () => {
  await runAuditSealingPass()
  await takeDueAuditCheckpoint(signingKey)
})
