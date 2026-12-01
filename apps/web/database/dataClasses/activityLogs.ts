import { type activityLogs } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const activityLogsDataClasses = {
  activity_logs: {
    class: "operationalLog",
    subject: {
      polymorphic: {
        typeColumn: "entityType",
        idColumn: "entityId",
        targets: {
          client: "clients",
          lead: "leads",
          project: "projects",
          proposal: "proposals",
          invoice: "invoices",
          contract: "contracts",
          credit_note: "credit_notes",
          recurring_invoice: "recurring_invoices",
          time_entry: "time_entries",
          expense: "expenses",
          payment: "payments"
        }
      }
    },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      entityType: { sensitivity: "normal", freeText: false },
      entityId: { sensitivity: "normal", freeText: false },
      action: { sensitivity: "normal", freeText: false },
      messageKey: { sensitivity: "normal", freeText: false },
      // Free text: some events copy typed text here, such as a contract title, not only names.
      messageArgs: { subject: { kind: "indirect" }, sensitivity: "personal", freeText: true },
      readAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof activityLogs>>
}
