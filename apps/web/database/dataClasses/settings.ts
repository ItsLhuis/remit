import { type settings } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const settingsDataClasses = {
  settings: {
    class: "configuration",
    subject: { kind: "none" },
    columns: {
      id: { sensitivity: "normal", freeText: false },

      // Business profile: the instance's own business details are party master with no subject,
      // because the instance's own business is not a party row any foreign key could lead to.
      businessName: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessEmail: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessPhone: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessWebsite: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessTaxId: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessLogoUploadId: { class: "partyMaster", sensitivity: "normal", freeText: false },
      businessAddressLine1: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessAddressLine2: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessCity: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessState: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessPostalCode: { class: "partyMaster", sensitivity: "personal", freeText: false },
      businessCountry: { class: "partyMaster", sensitivity: "normal", freeText: false },

      // Locale
      defaultCurrency: { sensitivity: "normal", freeText: false },
      defaultLocale: { sensitivity: "normal", freeText: false },
      defaultTimezone: { sensitivity: "normal", freeText: false },

      // Invoicing
      paymentTermsDays: { sensitivity: "normal", freeText: false },
      proposalValidityDays: { sensitivity: "normal", freeText: false },
      defaultNotesInvoice: { sensitivity: "normal", freeText: true },
      defaultInvoiceFooter: { sensitivity: "normal", freeText: true },
      defaultNotesProposal: { sensitivity: "normal", freeText: true },
      invoicePrefix: { sensitivity: "normal", freeText: false },
      proposalPrefix: { sensitivity: "normal", freeText: false },
      contractPrefix: { sensitivity: "normal", freeText: false },
      creditNotePrefix: { sensitivity: "normal", freeText: false },
      nextInvoiceNumber: { sensitivity: "normal", freeText: false },
      nextProposalNumber: { sensitivity: "normal", freeText: false },
      nextContractNumber: { sensitivity: "normal", freeText: false },
      nextCreditNoteNumber: { sensitivity: "normal", freeText: false },
      numberPaddingWidth: { sensitivity: "normal", freeText: false },

      // Late fees
      lateFeeEnabled: { sensitivity: "normal", freeText: false },
      lateFeeType: { sensitivity: "normal", freeText: false },
      lateFeePercentage: { sensitivity: "normal", freeText: false },
      lateFeeAmountCents: { sensitivity: "normal", freeText: false },
      lateFeeGraceDays: { sensitivity: "normal", freeText: false },
      lateFeeMaxCents: { sensitivity: "normal", freeText: false },

      // Retention
      retentionTrashDays: { sensitivity: "normal", freeText: false },
      retentionFinancialDays: { sensitivity: "normal", freeText: false },

      // Time tracking
      defaultHourlyRateCents: { sensitivity: "normal", freeText: false },

      // Payments
      paymentIban: { class: "partyMaster", sensitivity: "sensitive", freeText: false },
      paymentBankName: { class: "partyMaster", sensitivity: "sensitive", freeText: false },
      paymentInstructions: { class: "partyMaster", sensitivity: "sensitive", freeText: true },
      stripePublishableKey: { sensitivity: "normal", freeText: false },
      stripeSecretKey: { class: "credential", sensitivity: "secret", freeText: false },
      stripeWebhookSecret: { class: "credential", sensitivity: "secret", freeText: false },
      stripeTestConnectionAt: { class: "operationalLog", sensitivity: "normal", freeText: false },

      // Email
      emailProvider: { sensitivity: "normal", freeText: false },
      smtpHost: { sensitivity: "normal", freeText: false },
      smtpPort: { sensitivity: "normal", freeText: false },
      smtpUser: { sensitivity: "personal", freeText: false },
      smtpPass: { class: "credential", sensitivity: "secret", freeText: false },
      smtpSecure: { sensitivity: "normal", freeText: false },
      resendApiKey: { class: "credential", sensitivity: "secret", freeText: false },
      emailFromName: { sensitivity: "personal", freeText: false },
      emailFromAddress: { sensitivity: "personal", freeText: false },
      emailTestSendAt: { class: "operationalLog", sensitivity: "normal", freeText: false },

      // Reminders
      reminderBeforeDueDays: { sensitivity: "normal", freeText: false },
      reminderAfterDueDays: { sensitivity: "normal", freeText: false },

      // Backups
      backupDestination: { sensitivity: "normal", freeText: false },
      backupCadence: { sensitivity: "normal", freeText: false },
      backupRetentionDaily: { sensitivity: "normal", freeText: false },
      backupRetentionWeekly: { sensitivity: "normal", freeText: false },
      backupRetentionMonthly: { sensitivity: "normal", freeText: false },
      backupS3Bucket: { sensitivity: "normal", freeText: false },
      backupS3Region: { sensitivity: "normal", freeText: false },
      backupS3Endpoint: { sensitivity: "normal", freeText: false },
      backupS3AccessKey: { class: "credential", sensitivity: "secret", freeText: false },
      backupS3SecretKey: { class: "credential", sensitivity: "secret", freeText: false },
      backupTestConnectionAt: { class: "operationalLog", sensitivity: "normal", freeText: false },
      backupLastSuccessAt: { class: "operationalLog", sensitivity: "normal", freeText: false },
      backupLastFailureAt: { class: "operationalLog", sensitivity: "normal", freeText: false },
      backupLastFailureReason: { class: "operationalLog", sensitivity: "normal", freeText: true },

      // Assistant access
      mcpEnabled: { sensitivity: "normal", freeText: false },

      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof settings>>
}
