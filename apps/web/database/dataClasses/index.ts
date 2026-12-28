import { activityLogsDataClasses } from "./activityLogs"
import { apiTokensDataClasses } from "./apiTokens"
import { attachmentsDataClasses } from "./attachments"
import { auditLogsDataClasses } from "./auditLogs"
import { auditSealsDataClasses } from "./auditSeals"
import { authDataClasses } from "./auth"
import { clientContactsDataClasses } from "./clientContacts"
import { clientsDataClasses } from "./clients"
import { contractsDataClasses } from "./contracts"
import { contractSignaturesDataClasses } from "./contractSignatures"
import { creditNotesDataClasses } from "./creditNotes"
import { dataExportsDataClasses } from "./dataExports"
import { emailLogsDataClasses } from "./emailLogs"
import { evidenceCheckpointsDataClasses } from "./evidenceCheckpoints"
import { expensesDataClasses } from "./expenses"
import { instanceDataClasses } from "./instance"
import { invoicesDataClasses } from "./invoices"
import { leadsDataClasses } from "./leads"
import { lineItemsDataClasses } from "./lineItems"
import { objectDeletionsDataClasses } from "./objectDeletions"
import { organizationsDataClasses } from "./organizations"
import { paymentsDataClasses } from "./payments"
import { projectsDataClasses } from "./projects"
import { proposalOtpsDataClasses } from "./proposalOtps"
import { proposalsDataClasses } from "./proposals"
import { recurringInvoicesDataClasses } from "./recurringInvoices"
import { reportExportsDataClasses } from "./reportExports"
import { settingsDataClasses } from "./settings"
import { tasksDataClasses } from "./tasks"
import { taxRatesDataClasses } from "./taxRates"
import { templatesDataClasses } from "./templates"
import { timeEntriesDataClasses } from "./timeEntries"
import { type DataClassRegistry } from "./types"
import { uploadsDataClasses } from "./uploads"
import { webhooksDataClasses } from "./webhooks"

export * from "./types"

// Keyed by SQL table name, with columns keyed by Drizzle property name. Every module imports its
// tables as types only, so the registry loads without `lib/config/env`, which
// `database/schema/helpers.ts` reads at load.
export const dataClassRegistry: DataClassRegistry = {
  ...activityLogsDataClasses,
  ...apiTokensDataClasses,
  ...attachmentsDataClasses,
  ...auditLogsDataClasses,
  ...auditSealsDataClasses,
  ...authDataClasses,
  ...clientContactsDataClasses,
  ...clientsDataClasses,
  ...contractsDataClasses,
  ...contractSignaturesDataClasses,
  ...creditNotesDataClasses,
  ...dataExportsDataClasses,
  ...emailLogsDataClasses,
  ...evidenceCheckpointsDataClasses,
  ...expensesDataClasses,
  ...instanceDataClasses,
  ...invoicesDataClasses,
  ...leadsDataClasses,
  ...lineItemsDataClasses,
  ...objectDeletionsDataClasses,
  ...organizationsDataClasses,
  ...paymentsDataClasses,
  ...projectsDataClasses,
  ...proposalOtpsDataClasses,
  ...proposalsDataClasses,
  ...recurringInvoicesDataClasses,
  ...reportExportsDataClasses,
  ...settingsDataClasses,
  ...tasksDataClasses,
  ...taxRatesDataClasses,
  ...templatesDataClasses,
  ...timeEntriesDataClasses,
  ...uploadsDataClasses,
  ...webhooksDataClasses
}
