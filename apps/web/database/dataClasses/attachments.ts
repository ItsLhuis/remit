import { type attachments } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const attachmentsDataClasses = {
  attachments: {
    class: { fromParent: ["clientId", "projectId", "invoiceId", "expenseId"] },
    subject: { fromParent: ["clientId", "projectId", "invoiceId", "expenseId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      clientId: { sensitivity: "normal", freeText: false },
      projectId: { sensitivity: "normal", freeText: false },
      invoiceId: { sensitivity: "normal", freeText: false },
      expenseId: { sensitivity: "normal", freeText: false },
      uploadId: { sensitivity: "normal", freeText: false },
      title: { sensitivity: "normal", freeText: true },
      uploadedByUserId: {
        subject: { kind: "principal", path: ["uploadedByUserId"] },
        sensitivity: "normal",
        freeText: false
      },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof attachments>>
}
