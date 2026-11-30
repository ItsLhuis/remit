import { type contractSignatures } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

const signerSubject = { kinds: ["party"], byValue: ["signerName", "signerEmail"] } as const

export const contractSignaturesDataClasses = {
  contract_signatures: {
    class: "contractEvidence",
    subject: { kind: "party", path: ["contractId", "clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      contractId: { sensitivity: "normal", freeText: false },
      // The signer typed these on the public page; no foreign key leads to the person who signed.
      signerName: { subject: signerSubject, sensitivity: "personal", freeText: false },
      signerEmail: { subject: signerSubject, sensitivity: "personal", freeText: false },
      // Personal: `getContractConsentText` in features/contracts/publicQueries.ts quotes
      // `settings.business_name`, which is personal.
      consentText: { sensitivity: "personal", freeText: false },
      ipAddress: { sensitivity: "personal", freeText: false },
      userAgent: { sensitivity: "personal", freeText: false },
      signedPdfUploadId: { sensitivity: "normal", freeText: false },
      signedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof contractSignatures>>
}
