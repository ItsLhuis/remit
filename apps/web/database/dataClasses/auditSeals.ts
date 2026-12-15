import { type auditSealedRows, type auditSeals } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

// The hash chain over `audit_logs`: sequence numbers, transaction ids, counts, times and hashes.
// A row hash names no one, and a seal or a sealed-row record points at audit rows by `seq` alone,
// so neither table has a subject of its own.
export const auditSealsDataClasses = {
  audit_seals: {
    class: "audit",
    subject: { kind: "none" },
    columns: {
      sealNo: { sensitivity: "normal", freeText: false },
      epoch: { sensitivity: "normal", freeText: false },
      horizon: { sensitivity: "normal", freeText: false },
      firstSeq: { sensitivity: "normal", freeText: false },
      lastSeq: { sensitivity: "normal", freeText: false },
      rowCount: { sensitivity: "normal", freeText: false },
      rowsDigest: { sensitivity: "normal", freeText: false },
      chainHash: { sensitivity: "normal", freeText: false },
      genesisNonce: { sensitivity: "normal", freeText: false },
      sealedAt: { sensitivity: "normal", freeText: false },
      watermark: { sensitivity: "normal", freeText: false },
      watermarkCandidateSeq: { sensitivity: "normal", freeText: false },
      watermarkCandidateXid: { sensitivity: "normal", freeText: false },
      caughtUp: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof auditSeals>>,
  audit_sealed_rows: {
    class: "audit",
    subject: { kind: "none" },
    columns: {
      seq: { sensitivity: "normal", freeText: false },
      sealNo: { sensitivity: "normal", freeText: false },
      encodingVersion: { sensitivity: "normal", freeText: false },
      rowHash: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof auditSealedRows>>
}
