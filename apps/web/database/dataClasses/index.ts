import { apiTokensDataClasses } from "./apiTokens"
import { authDataClasses } from "./auth"
import { clientContactsDataClasses } from "./clientContacts"
import { clientsDataClasses } from "./clients"
import { contractsDataClasses } from "./contracts"
import { contractSignaturesDataClasses } from "./contractSignatures"
import { creditNotesDataClasses } from "./creditNotes"
import { emailLogsDataClasses } from "./emailLogs"
import { expensesDataClasses } from "./expenses"
import { invoicesDataClasses } from "./invoices"
import { leadsDataClasses } from "./leads"
import { lineItemsDataClasses } from "./lineItems"
import { organizationsDataClasses } from "./organizations"
import { paymentsDataClasses } from "./payments"
import { proposalOtpsDataClasses } from "./proposalOtps"
import { proposalsDataClasses } from "./proposals"
import { recurringInvoicesDataClasses } from "./recurringInvoices"
import { settingsDataClasses } from "./settings"
import { taxRatesDataClasses } from "./taxRates"
import { templatesDataClasses } from "./templates"
import { type DataClassRegistry } from "./types"
import { webhooksDataClasses } from "./webhooks"

export * from "./types"

// Keyed by SQL table name, with columns keyed by Drizzle property name. Every module imports its
// tables as types only, so the registry loads without `lib/config/env`, which
// `database/schema/helpers.ts` reads at load.
export const dataClassRegistry: DataClassRegistry = {
  ...apiTokensDataClasses,
  ...authDataClasses,
  ...clientContactsDataClasses,
  ...clientsDataClasses,
  ...contractsDataClasses,
  ...contractSignaturesDataClasses,
  ...creditNotesDataClasses,
  ...emailLogsDataClasses,
  ...expensesDataClasses,
  ...invoicesDataClasses,
  ...leadsDataClasses,
  ...lineItemsDataClasses,
  ...organizationsDataClasses,
  ...paymentsDataClasses,
  ...proposalOtpsDataClasses,
  ...proposalsDataClasses,
  ...recurringInvoicesDataClasses,
  ...settingsDataClasses,
  ...taxRatesDataClasses,
  ...templatesDataClasses,
  ...webhooksDataClasses
}
