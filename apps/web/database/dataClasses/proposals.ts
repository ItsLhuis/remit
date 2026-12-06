import { type proposals } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const proposalsDataClasses = {
  proposals: {
    class: "quote",
    subject: { kind: "party", path: ["clientId"] },
    states: {
      column: "status",
      classes: {
        draft: "quote",
        sent: "correspondence",
        rejected: "correspondence",
        accepted: "contractEvidence"
      }
    },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      projectId: { sensitivity: "normal", freeText: false },
      clientId: { sensitivity: "normal", freeText: false },
      templateId: { sensitivity: "normal", freeText: false },
      pdfUploadId: { sensitivity: "normal", freeText: false },
      number: { sensitivity: "normal", freeText: false },
      status: { sensitivity: "normal", freeText: false },
      currency: { sensitivity: "normal", freeText: false },
      discountType: { sensitivity: "normal", freeText: false },
      discountPercentage: { sensitivity: "normal", freeText: false },
      discountAmountCents: { sensitivity: "normal", freeText: false },
      subtotalCents: { sensitivity: "normal", freeText: false },
      discountAmountTotalCents: { sensitivity: "normal", freeText: false },
      taxAmountCents: { sensitivity: "normal", freeText: false },
      totalCents: { sensitivity: "normal", freeText: false },
      validUntil: { sensitivity: "normal", freeText: false },
      notes: { sensitivity: "personal", freeText: true },
      publicToken: { class: "credential", sensitivity: "secret", freeText: false },
      // The recipient's viewing behaviour, not document content.
      firstViewedAt: { class: "operationalLog", sensitivity: "personal", freeText: false },
      lastViewedAt: { class: "operationalLog", sensitivity: "personal", freeText: false },
      viewCount: { class: "operationalLog", sensitivity: "personal", freeText: false },
      issuedAt: { sensitivity: "normal", freeText: false },
      lockedAt: { sensitivity: "normal", freeText: false },
      respondedAt: { sensitivity: "normal", freeText: false },
      respondedIp: { sensitivity: "personal", freeText: false },
      // The client's or a contact's address, which no foreign key leads to.
      respondedByEmail: {
        subject: { kinds: ["party"], byValue: ["respondedByEmail"] },
        sensitivity: "personal",
        freeText: false
      },
      rejectionReason: { sensitivity: "personal", freeText: true },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof proposals>>
}
