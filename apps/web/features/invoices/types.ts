import { type InvoiceFormInputValues, type InvoiceStatus, type InvoiceViewStatus } from "./schemas"
import { type InvoicesSummaryResult } from "./services"

export type InvoiceDefaults = {
  defaultCurrency: string
  defaultLocale: string
  defaultTimezone: string
  paymentTermsDays: number
  defaultNotesInvoice: string
}

export type InvoiceTaxRateOption = {
  id: string
  name: string
  percentage: string
  isDefault: boolean
}

export type InvoiceTemplateOption = {
  id: string
  name: string
}

// Every field a computed status needs travels with the row. `deriveInvoiceStatusView` is pure, so a
// list that omitted `amountPaidCents` or `paidAt` would silently render `sent` where the invoice is
// really overdue or partially paid.
export type InvoiceListItem = {
  id: string
  projectId: string | null
  number: string
  status: InvoiceStatus
  currency: string
  totalCents: number
  amountPaidCents: number
  // The sum of the live credit notes against the invoice, so a list row derives what is still owed
  // through the same `getInvoiceOutstandingCents` the invoice page does.
  creditedCents: number
  issueDate: Date | null
  dueDate: Date | null
  paidAt: Date | null
  createdAt: Date
}

export type InvoiceListPageData = {
  projectId: string
  projectName: string
  currency: string
  invoices: InvoiceListItem[]
  summary: InvoicesSummaryResult
  defaults: InvoiceDefaults
}

// The instance-wide row. Unlike `InvoiceListItem` it carries `viewStatus` already derived rather than
// the fields to derive it from: the overview's status filter runs in SQL, so the server must pick the
// instant the rule is evaluated against, and the badge has to agree with the filter that selected the
// row. `parentLabel` is the project name when the invoice has one and the client name otherwise:
// the project is optional, the client is always there.
export type InvoiceOverviewItem = {
  id: string
  number: string
  status: InvoiceStatus
  viewStatus: InvoiceViewStatus
  currency: string
  totalCents: number
  amountPaidCents: number
  outstandingCents: number
  issueDate: Date | null
  dueDate: Date | null
  paidAt: Date | null
  createdAt: Date
  parentLabel: string
  projectId: string | null
  clientId: string | null
  clientName: string
}

export type InvoiceOverviewClientOption = {
  id: string
  name: string
}

export type InvoiceOverviewFilterOptions = {
  clients: InvoiceOverviewClientOption[]
}

export type InvoiceOverviewPageData = {
  invoices: InvoiceOverviewItem[]
  rowCount: number
  summary: InvoicesSummaryResult
  filterOptions: InvoiceOverviewFilterOptions
  defaults: InvoiceDefaults
}

export type InvoiceDetailLineItem = {
  id: string
  position: number
  description: string
  unit: string
  quantity: string
  unitPrice: string
  discountPercentage: string | null
  discountAmountCents: number | null
  taxPercentage: string
  subtotalCents: number
  taxAmountCents: number
  totalCents: number
}

// The three states a document's public link can be in. `unissued` and `revoked` both mean "no URL
// resolves", and the token cannot tell them apart — it is absent in both cases. The
// document's own lifecycle is what distinguishes them: a draft has never been handed out, a revoked
// document was and had its link withdrawn. Duplicated per feature rather than shared, like the
// decoy token in each `publicQueries.ts`, because no feature may reach into another's read models.
export type PublicLinkState = "unissued" | "live" | "revoked"

// What the detail screen needs to say where a late fee came from. `appliedAt` and `policy` are read
// back out of the `invoice.late_fee.applied` audit entry rather than stored on the invoice: the
// audit row already holds them, and a settings change afterwards must not rewrite the terms an
// invoice was charged under. Both are null when that entry is gone — the fee itself still stands,
// and the card says only what it can prove.
export type InvoiceLateFeePolicySnapshot =
  | { kind: "percentage"; percentage: string }
  | { kind: "fixed"; amountCents: number; currency: string }

export type InvoiceLateFee = {
  feeCents: number
  appliedAt: Date | null
  daysLate: number | null
  policy: InvoiceLateFeePolicySnapshot | null
  // Whether the layout this invoice renders with prints `invoice.lateFee`. Only an owner's template
  // can leave it off; the built-in layout prints every figure that applies.
  shownOnDocument: boolean
}

export type InvoiceDetail = {
  id: string
  projectId: string | null
  projectName: string
  clientId: string | null
  clientName: string
  proposalId: string | null
  number: string
  status: InvoiceStatus
  currency: string
  subtotalCents: number
  discountAmountTotalCents: number
  taxAmountCents: number
  totalCents: number
  amountPaidCents: number
  creditedCents: number
  discountPercentage: string | null
  discountAmountCents: number | null
  issueDate: Date | null
  dueDate: Date | null
  paidAt: Date | null
  notes: string
  viewCount: number
  templateName: string | null
  // Null unless the link is live: a draft has never been handed out, and a revoked invoice has no
  // token at all. `publicLinkState` is what tells those two apart — see `getInvoiceDetail` in
  // queries.ts.
  publicPath: string | null
  publicLinkState: PublicLinkState
  // Null until the nightly sweep charges one. A waived fee is `feeCents: 0` rather than null, so the
  // card can say a fee was charged and then waived (see `assessLateFee` in services/lateFee.ts).
  lateFee: InvoiceLateFee | null
  lineItems: InvoiceDetailLineItem[]
  defaults: InvoiceDefaults
}

export type PublicInvoiceIssuer = {
  name: string
  email: string | null
}

// The payment affordances an anonymous holder may see. It is `PublicPaymentBlock` from
// `@/features/settings/server` flattened onto the invoice, so the page never has to know that the
// two come from different tables. `stripeConfigured` is a boolean and never a key, and is also false
// when this invoice cannot be paid by card.
export type PublicInvoicePayment = {
  bankName: string | null
  ibanDisplay: string | null
  instructions: string | null
  hasBankTransferDetails: boolean
  stripeConfigured: boolean
}

export type PublicInvoiceCreditNote = {
  number: string
  issuedAt: Date
  totalCents: number
}

// Carries neither `id` nor `publicToken`: this model is serialized into an anonymous page, and the
// token is a bearer credential. `viewStatus` is derived server-side so the badge cannot disagree
// with the amounts printed beside it.
export type PublicInvoice = {
  number: string
  status: InvoiceStatus
  viewStatus: InvoiceViewStatus
  currency: string
  subtotalCents: number
  discountAmountTotalCents: number
  taxAmountCents: number
  lateFeeCents: number | null
  totalCents: number
  amountPaidCents: number
  creditedCents: number
  outstandingCents: number
  issueDate: Date | null
  dueDate: Date | null
  paidAt: Date | null
  notes: string
  preparedFor: string
  issuer: PublicInvoiceIssuer
  locale: string
  timeZone: string
  payment: PublicInvoicePayment
  lineItems: InvoiceDetailLineItem[]
  creditNotes: PublicInvoiceCreditNote[]
}

export type InvoiceFormData = InvoiceFormInputValues & {
  id: string
  number: string
  status: InvoiceStatus
}

// The action result shapes live here rather than in mutations.ts so conversion.ts and
// mutationContext.ts can name them without importing a "use server" module.
export type InvoiceMutationResult = { data: { invoice: InvoiceFormData } } | { error: string }

// `emailed` is false when no mail provider is configured: the invoice is sent and its link live, but
// the client's copy is not mailed, and the dialog says so rather than reporting a success.
export type SendInvoiceResult = { data: { id: string; emailed: boolean } } | { error: string }

export type MarkInvoicePaidResult = { data: { id: string } } | { error: string }

export type DeleteInvoiceResult = { data: { id: string } } | { error: string }

export type InvoicePublicLinkResult = { data: { id: string } } | { error: string }

export type AdjustInvoiceLateFeeResult =
  { data: { id: string; lateFeeCents: number } } | { error: string }

// An accepted proposal that has not been turned into an invoice yet. `totalCents` and `currency`
// travel with it so the conversion dialog can show what the invoice will be worth before the write.
export type ConvertibleProposalOption = {
  id: string
  number: string
  currency: string
  totalCents: number
}

// Feature-internal: the conversion path's authoritative copy of an accepted proposal, read straight
// from the tables rather than through a form, so the invoice cannot be seeded with numbers the
// client never accepted. `taxPercentage` is the proposal line's stored snapshot and is carried over
// verbatim — re-reading `tax_rates` here would let a rate edited after acceptance move the invoice.
// Not exported from index.ts or server.ts: only mutations.ts consumes it.
export type ProposalInvoiceSnapshotLine = {
  description: string
  unit: string | null
  quantity: string
  unitPrice: string
  discountType: "percentage" | "fixed" | null
  discountPercentage: string | null
  discountAmountCents: number | null
  taxRateId: string | null
  taxPercentage: string
}

export type ProposalInvoiceSnapshot = {
  id: string
  projectId: string | null
  clientId: string | null
  currency: string
  notes: string | null
  discountType: "percentage" | "fixed" | null
  discountPercentage: string | null
  discountAmountCents: number | null
  lineItems: ProposalInvoiceSnapshotLine[]
}

export type InvoiceEditorData = {
  projectId: string
  projectName: string
  defaults: InvoiceDefaults
  taxRates: InvoiceTaxRateOption[]
  templates: InvoiceTemplateOption[]
}

export type BillableTargetInvoice = {
  id: string
  number: string
  clientId: string | null
  currency: string
  totalCents: number
}
