export {
  calculateOutstandingBalanceCents,
  isOutstandingInvoiceStatus,
  OUTSTANDING_INVOICE_STATUSES,
  type OutstandingInvoiceInput,
  type OutstandingInvoiceStatus
} from "./calculateOutstandingBalance"

export { getClientHealth, type ClientHealth, type ClientHealthInput } from "./clientHealth"

export {
  listRecipientIdentities,
  resolveDocumentRecipient,
  type ClientRecipient,
  type RecipientClient,
  type RecipientContact
} from "./clientRecipients"

export {
  summarizeClients,
  type ClientBalanceRow,
  type ClientsSummary,
  type ClientsSummaryInput,
  type ClientSummaryRow,
  type OutstandingByCurrency
} from "./summarizeClients"

export {
  buildClientBillingTrend,
  type ClientBillingPoint,
  type ClientBillingTrendInput,
  type ClientInvoiceTrendRow,
  type ClientTrendCountRow
} from "./buildClientBillingTrend"

export { getOutstandingShares } from "./outstandingShares"

export { summarizePortalOutstanding, type PortalOutstandingRow } from "./portalStatement"

export { PORTAL_PAGE_SIZE, resolvePortalPage, type PortalPageWindow } from "./portalPaging"

export { formatLocation } from "./formatLocation"
