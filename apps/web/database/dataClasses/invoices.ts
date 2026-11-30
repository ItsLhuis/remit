import { type invoices } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const invoicesDataClasses = {
  invoices: {
    class: "fiscalDocument",
    subject: { kind: "party", path: ["clientId"] },
    states: {
      column: "status",
      classes: {
        draft: "workRecord",
        sent: "fiscalDocument",
        paid: "fiscalDocument"
      }
    },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      projectId: { sensitivity: "normal", freeText: false },
      clientId: { sensitivity: "normal", freeText: false },
      proposalId: { sensitivity: "normal", freeText: false },
      recurringInvoiceId: { sensitivity: "normal", freeText: false },
      templateId: { sensitivity: "normal", freeText: false },
      pdfUploadId: { sensitivity: "normal", freeText: false },
      number: { sensitivity: "normal", freeText: false },
      status: { sensitivity: "normal", freeText: false },
      currency: { sensitivity: "normal", freeText: false },
      exchangeRate: { sensitivity: "normal", freeText: false },
      discountType: { sensitivity: "normal", freeText: false },
      discountPercentage: { sensitivity: "normal", freeText: false },
      discountAmountCents: { sensitivity: "normal", freeText: false },
      subtotalCents: { sensitivity: "normal", freeText: false },
      discountAmountTotalCents: { sensitivity: "normal", freeText: false },
      taxAmountCents: { sensitivity: "normal", freeText: false },
      totalCents: { sensitivity: "normal", freeText: false },
      amountPaidCents: { sensitivity: "normal", freeText: false },
      issueDate: { sensitivity: "normal", freeText: false },
      dueDate: { sensitivity: "normal", freeText: false },
      paidAt: { sensitivity: "normal", freeText: false },
      lateFeeCents: { sensitivity: "normal", freeText: false },
      notes: { sensitivity: "personal", freeText: true },
      publicToken: { class: "credential", sensitivity: "secret", freeText: false },
      // The recipient's viewing behaviour, not document content.
      firstViewedAt: { class: "operationalLog", sensitivity: "personal", freeText: false },
      lastViewedAt: { class: "operationalLog", sensitivity: "personal", freeText: false },
      viewCount: { class: "operationalLog", sensitivity: "personal", freeText: false },
      // The business's own dunning state, not recipient behaviour: `claimReminder` in
      // features/invoices/jobs.ts sets it as a once-a-day claim before a reminder goes out.
      lastReminderSentAt: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof invoices>>
}
