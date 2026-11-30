import { type expenses } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const expensesDataClasses = {
  // An expense without a client, such as a bank fee, has no subject.
  expenses: {
    class: "supportingVoucher",
    subject: { kind: "party", path: ["clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      projectId: { sensitivity: "normal", freeText: false },
      clientId: { sensitivity: "normal", freeText: false },
      amountCents: { sensitivity: "normal", freeText: false },
      currency: { sensitivity: "normal", freeText: false },
      category: { sensitivity: "normal", freeText: false },
      description: { sensitivity: "normal", freeText: true },
      spentAt: { sensitivity: "normal", freeText: false },
      receiptUploadId: { sensitivity: "normal", freeText: false },
      rebillable: { sensitivity: "normal", freeText: false },
      markupPercentage: { sensitivity: "normal", freeText: false },
      invoicedInId: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof expenses>>
}
