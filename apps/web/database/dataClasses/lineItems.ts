import { type lineItems } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const lineItemsDataClasses = {
  line_items: {
    class: { fromParent: ["proposalId", "invoiceId", "creditNoteId"] },
    subject: { fromParent: ["proposalId", "invoiceId", "creditNoteId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      proposalId: { sensitivity: "normal", freeText: false },
      invoiceId: { sensitivity: "normal", freeText: false },
      creditNoteId: { sensitivity: "normal", freeText: false },
      taxRateId: { sensitivity: "normal", freeText: false },
      position: { sensitivity: "normal", freeText: false },
      description: { sensitivity: "normal", freeText: true },
      unit: { sensitivity: "normal", freeText: false },
      quantity: { sensitivity: "normal", freeText: false },
      unitPriceCents: { sensitivity: "normal", freeText: false },
      discountType: { sensitivity: "normal", freeText: false },
      discountPercentage: { sensitivity: "normal", freeText: false },
      discountAmountCents: { sensitivity: "normal", freeText: false },
      taxPercentageSnapshot: { sensitivity: "normal", freeText: false },
      subtotalCents: { sensitivity: "normal", freeText: false },
      taxAmountCents: { sensitivity: "normal", freeText: false },
      totalCents: { sensitivity: "normal", freeText: false },
      sourceTimeEntryId: { sensitivity: "normal", freeText: false },
      sourceExpenseId: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof lineItems>>
}
