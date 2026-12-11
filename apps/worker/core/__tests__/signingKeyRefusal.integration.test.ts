import { expect, test, vi } from "vitest"

import { loadWorkerFeatureModules } from "../loadWorkerFeatureModules"

// The worker's start path (`worker.ts`) exits non-zero when loading the feature modules fails, so a
// module load that rejects is the worker refusing to start. An integration test for the reason the
// job-catalog test gives: the modules reach the web database client and `lib/config/env.ts`.
test("refuses to start without a readable audit signing key, naming the variable and the command", async () => {
  vi.stubEnv("REMIT_AUDIT_SIGNING_KEY_FILE", ".tmp/integration-secrets/missing.key")

  await expect(loadWorkerFeatureModules()).rejects.toThrow(
    /REMIT_AUDIT_SIGNING_KEY_FILE.*pnpm remit:generate-audit-signing-key/
  )
}, 120_000)
