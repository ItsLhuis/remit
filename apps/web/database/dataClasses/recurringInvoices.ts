import { type recurringInvoices } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const recurringInvoicesDataClasses = {
  recurring_invoices: {
    class: "workRecord",
    subject: { kind: "party", path: ["clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      clientId: { sensitivity: "normal", freeText: false },
      projectId: { sensitivity: "normal", freeText: false },
      templateId: { sensitivity: "normal", freeText: false },
      name: { sensitivity: "normal", freeText: false },
      status: { sensitivity: "normal", freeText: false },
      cadence: { sensitivity: "normal", freeText: false },
      cadenceDay: { sensitivity: "normal", freeText: false },
      nextRunAt: { sensitivity: "normal", freeText: false },
      lastRunAt: { sensitivity: "normal", freeText: false },
      endAfterCount: { sensitivity: "normal", freeText: false },
      endByDate: { sensitivity: "normal", freeText: false },
      occurrencesGenerated: { sensitivity: "normal", freeText: false },
      autoSend: { sensitivity: "normal", freeText: false },
      currency: { sensitivity: "normal", freeText: false },
      lineItemsBlueprint: { sensitivity: "normal", freeText: true },
      includedHours: { sensitivity: "normal", freeText: false },
      overageRateCents: { sensitivity: "normal", freeText: false },
      notes: { sensitivity: "personal", freeText: true },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof recurringInvoices>>
}
