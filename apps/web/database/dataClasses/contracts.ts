import { type contracts } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const contractsDataClasses = {
  contracts: {
    class: "contractEvidence",
    subject: { kind: "party", path: ["clientId"] },
    states: {
      column: "status",
      classes: {
        draft: "workRecord",
        sent: "contractEvidence",
        signed: "contractEvidence",
        expired: "contractEvidence",
        terminated: "contractEvidence"
      }
    },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      projectId: { sensitivity: "normal", freeText: false },
      clientId: { sensitivity: "normal", freeText: false },
      proposalId: { sensitivity: "normal", freeText: false },
      templateId: { sensitivity: "normal", freeText: false },
      pdfUploadId: { sensitivity: "normal", freeText: false },
      number: { sensitivity: "normal", freeText: false },
      title: { sensitivity: "normal", freeText: true },
      status: { sensitivity: "normal", freeText: false },
      // Image blocks carry an `uploadId` with no foreign key behind it, which
      // `readUploadReferences` in lib/storage/objectDeletions.ts reads with a JSON path.
      blocks: {
        subject: { kind: "indirect" },
        sensitivity: "personal",
        freeText: true,
        uploadReference: "blockUploadIds"
      },
      publicToken: { class: "credential", sensitivity: "secret", freeText: false },
      issuedAt: { sensitivity: "normal", freeText: false },
      effectiveFrom: { sensitivity: "normal", freeText: false },
      effectiveUntil: { sensitivity: "normal", freeText: false },
      terminatedAt: { sensitivity: "normal", freeText: false },
      terminationReason: { sensitivity: "personal", freeText: true },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof contracts>>
}
