import { type payments } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const paymentsDataClasses = {
  payments: {
    class: "supportingVoucher",
    subject: { kind: "party", path: ["invoiceId", "clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      invoiceId: { sensitivity: "normal", freeText: false },
      method: { sensitivity: "normal", freeText: false },
      amountCents: { sensitivity: "normal", freeText: false },
      currency: { sensitivity: "normal", freeText: false },
      paidAt: { sensitivity: "normal", freeText: false },
      // Personal: a bank transfer's reference often carries the payer's name.
      reference: { sensitivity: "personal", freeText: true },
      stripePaymentIntentId: { sensitivity: "normal", freeText: false },
      notes: { sensitivity: "personal", freeText: true },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof payments>>
}
