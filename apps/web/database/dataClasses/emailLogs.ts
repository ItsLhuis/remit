import { type emailLogs } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

// Both kinds: features/team/invitationEmail.ts also writes rows, whose recipient is an invited
// workforce user rather than a client.
const recipientSubject = {
  kinds: ["party", "principal"],
  byValue: ["recipientEmail", "recipientName"]
} as const

export const emailLogsDataClasses = {
  // A team invitation email leaves `documentType` and `documentId` null.
  email_logs: {
    class: "correspondence",
    subject: {
      polymorphic: {
        typeColumn: "documentType",
        idColumn: "documentId",
        targets: { proposal: "proposals", invoice: "invoices", contract: "contracts" }
      }
    },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      documentType: { sensitivity: "normal", freeText: false },
      documentId: { sensitivity: "normal", freeText: false },
      templateId: { sensitivity: "normal", freeText: false },
      recipientEmail: { subject: recipientSubject, sensitivity: "personal", freeText: false },
      recipientName: { subject: recipientSubject, sensitivity: "personal", freeText: false },
      subject: { sensitivity: "personal", freeText: true },
      status: { sensitivity: "normal", freeText: false },
      pdfAttached: { sensitivity: "normal", freeText: false },
      provider: { sensitivity: "normal", freeText: false },
      providerMessageId: { sensitivity: "normal", freeText: false },
      sentAt: { sensitivity: "normal", freeText: false },
      // Personal: the provider's error message, stored as is, can quote the recipient address.
      errorMessage: { sensitivity: "personal", freeText: true },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof emailLogs>>
}
