import { type creditNotes } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const creditNotesDataClasses = {
  credit_notes: {
    class: "fiscalDocument",
    subject: { kind: "party", path: ["invoiceId", "clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      invoiceId: { sensitivity: "normal", freeText: false },
      pdfUploadId: { sensitivity: "normal", freeText: false },
      number: { sensitivity: "normal", freeText: false },
      reason: { sensitivity: "personal", freeText: true },
      currency: { sensitivity: "normal", freeText: false },
      subtotalCents: { sensitivity: "normal", freeText: false },
      taxAmountCents: { sensitivity: "normal", freeText: false },
      totalCents: { sensitivity: "normal", freeText: false },
      issuedAt: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof creditNotes>>
}
