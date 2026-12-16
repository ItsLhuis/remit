import { type auditSigningKeys, type evidenceCheckpoints } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

// Signed checkpoints and the public keys that verify them: numbers, hashes, times, public keys and
// signatures. A public key is meant to be handed to whoever verifies, so it is `normal`, and the
// private key it pairs with is never stored. Neither table names anyone.
export const evidenceCheckpointsDataClasses = {
  audit_signing_keys: {
    class: "audit",
    subject: { kind: "none" },
    columns: {
      keyId: { sensitivity: "normal", freeText: false },
      publicKey: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof auditSigningKeys>>,
  evidence_checkpoints: {
    class: "audit",
    subject: { kind: "none" },
    columns: {
      checkpointNo: { sensitivity: "normal", freeText: false },
      format: { sensitivity: "normal", freeText: false },
      instance: { sensitivity: "normal", freeText: false },
      auditEpoch: { sensitivity: "normal", freeText: false },
      auditSealNo: { sensitivity: "normal", freeText: false },
      auditLastSeq: { sensitivity: "normal", freeText: false },
      auditChainHash: { sensitivity: "normal", freeText: false },
      auditRowCount: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      keyId: { sensitivity: "normal", freeText: false },
      endorsesKeyId: { sensitivity: "normal", freeText: false },
      signature: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof evidenceCheckpoints>>
}
