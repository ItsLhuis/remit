import { createAuditSigningKeyFile } from "@/lib/auditChain/signingKey"

// The path `REMIT_AUDIT_SIGNING_KEY_FILE` names in apps/web/vitest.integration.config.ts and
// apps/worker/vitest.integration.config.ts; the three have to agree.
const INTEGRATION_AUDIT_SIGNING_KEY_FILE = ".tmp/integration-secrets/audit-signing.key"

// Vitest global setup for both integration configs: the job modules read the audit signing key when
// they load (`features/auditChain/jobs.ts`), so the suites need one. It is drawn on the first run
// under the gitignored `.tmp` and kept afterwards, never committed.
export async function setup(): Promise<void> {
  await createAuditSigningKeyFile(INTEGRATION_AUDIT_SIGNING_KEY_FILE, { keepExisting: true })
}
