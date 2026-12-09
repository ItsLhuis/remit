import { registerJobHandler } from "@/lib/jobs"

import { runAuditSealingPass } from "./systemWrites"

registerJobHandler("audit.seal.sweep", async () => {
  await runAuditSealingPass()
})
