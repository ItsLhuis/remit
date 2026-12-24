import { and, asc, desc, eq, isNull, sql, type SQL } from "drizzle-orm"

import { formatCentsForInput, normalizeDecimal } from "@remit/core"

import { database } from "@/database"
import {
  auditLogs,
  clients,
  invoices,
  lineItems,
  projects,
  proposals,
  taxRates,
  templates
} from "@/database/schema"

import { documentLayoutPlaces } from "@/features/templates/server"

import { getInvoiceCreditedTotalsSubquery, readInvoiceCreditedCents } from "./queryFragments"
import {
  invoiceIdSchema,
  invoiceListParamsSchema,
  lateFeeAuditMetadataSchema,
  type InvoiceDiscountKind,
  type InvoiceStatus,
  type LateFeeAuditMetadata
} from "./schemas"
import { summarizeInvoices } from "./services"
import {
  type BillableTargetInvoice,
  type ConvertibleProposalOption,
  type InvoiceDefaults,
  type InvoiceDetail,
  type InvoiceDetailLineItem,
  type InvoiceEditorData,
  type InvoiceFormData,
  type InvoiceLateFee,
  type InvoiceListItem,
  type InvoiceListPageData,
  type InvoiceTaxRateOption,
  type InvoiceTemplateOption,
  type ProposalInvoiceSnapshot,
  type PublicLinkState
} from "./types"

const invoiceListColumns = {
  id: invoices.id,
  projectId: invoices.projectId,
  number: invoices.number,
  status: invoices.status,
  currency: invoices.currency,
  totalCents: invoices.totalCents,
  amountPaidCents: invoices.amountPaidCents,
  issueDate: invoices.issueDate,
  dueDate: invoices.dueDate,
  paidAt: invoices.paidAt,
  createdAt: invoices.createdAt
}

type LineItemRow = typeof lineItems.$inferSelect

export async function getInvoiceDefaults(): Promise<InvoiceDefaults> {
  const row = await database.query.settings.findFirst({
    columns: {
      defaultCurrency: true,
      defaultLocale: true,
      defaultTimezone: true,
      paymentTermsDays: true,
      defaultNotesInvoice: true
    }
  })

  return {
    defaultCurrency: row?.defaultCurrency ?? "EUR",
    defaultLocale: row?.defaultLocale ?? "en",
    defaultTimezone: row?.defaultTimezone ?? "UTC",
    paymentTermsDays: row?.paymentTermsDays ?? 30,
    defaultNotesInvoice: row?.defaultNotesInvoice ?? ""
  }
}

// Scoped by `invoices.client_id` alone rather than also by the invoice's project's client, because
// `mutations.ts` denormalizes `project.clientId` onto every invoice it raises under a project. The
// clients feature reads the relationship the same way in `queries.ts` (the outstanding balance, the
// invoice count and the billing trend), so this list and the stat cards above it cannot disagree.
export async function listInvoicesByClient(
  clientId: string,
  defaultCurrency = "EUR"
): Promise<InvoiceListItem[]> {
  const rows = await selectInvoiceListRows(
    and(eq(invoices.clientId, clientId), isNull(invoices.deletedAt))
  )

  return rows.map((row) => toInvoiceListItem(row, defaultCurrency))
}

export async function listInvoicesByProject(
  projectId: string,
  defaultCurrency = "EUR"
): Promise<InvoiceListItem[]> {
  const rows = await selectInvoiceListRows(
    and(eq(invoices.projectId, projectId), isNull(invoices.deletedAt))
  )

  return rows.map((row) => toInvoiceListItem(row, defaultCurrency))
}

export async function getInvoicesPageData(input: unknown): Promise<InvoiceListPageData | null> {
  const parsed = invoiceListParamsSchema.safeParse(input)

  if (!parsed.success) return null

  const project = await database.query.projects.findFirst({
    where: and(eq(projects.id, parsed.data.projectId), isNull(projects.deletedAt)),
    columns: { id: true, name: true, currency: true }
  })

  if (!project) return null

  const defaults = await getInvoiceDefaults()
  const currency = project.currency ?? defaults.defaultCurrency
  const invoiceList = await listInvoicesByProject(project.id, currency)

  return {
    projectId: project.id,
    projectName: project.name,
    currency,
    invoices: invoiceList,
    summary: summarizeInvoices(invoiceList, new Date()),
    defaults
  }
}

export async function getInvoiceDetail(input: unknown): Promise<InvoiceDetail | null> {
  const parsed = invoiceIdSchema.safeParse(input)

  if (!parsed.success) return null

  const invoice = await database.query.invoices.findFirst({
    where: and(eq(invoices.id, parsed.data.id), isNull(invoices.deletedAt))
  })

  if (!invoice) return null

  const [project, client, template, rows, defaults, lateFee, creditedCents] = await Promise.all([
    invoice.projectId
      ? database.query.projects.findFirst({
          where: eq(projects.id, invoice.projectId),
          columns: { name: true }
        })
      : Promise.resolve(undefined),
    invoice.clientId
      ? database.query.clients.findFirst({
          where: eq(clients.id, invoice.clientId),
          columns: { name: true }
        })
      : Promise.resolve(undefined),
    invoice.templateId
      ? database.query.templates.findFirst({
          where: eq(templates.id, invoice.templateId),
          columns: { name: true }
        })
      : Promise.resolve(undefined),
    listInvoiceLineItems(invoice.id),
    getInvoiceDefaults(),
    getInvoiceLateFee(invoice),
    readInvoiceCreditedCents(invoice.id)
  ])

  return {
    id: invoice.id,
    projectId: invoice.projectId,
    projectName: project?.name ?? "",
    clientId: invoice.clientId,
    clientName: client?.name ?? "",
    proposalId: invoice.proposalId,
    number: invoice.number,
    status: invoice.status,
    currency: invoice.currency,
    subtotalCents: Number(invoice.subtotalCents),
    discountAmountTotalCents: Number(invoice.discountAmountTotalCents),
    taxAmountCents: Number(invoice.taxAmountCents),
    totalCents: Number(invoice.totalCents),
    amountPaidCents: Number(invoice.amountPaidCents),
    creditedCents,
    discountPercentage: toOptionalPlainDecimal(invoice.discountPercentage),
    discountAmountCents:
      invoice.discountAmountCents === null ? null : Number(invoice.discountAmountCents),
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    paidAt: invoice.paidAt,
    notes: invoice.notes ?? "",
    viewCount: invoice.viewCount,
    templateName: template?.name ?? null,
    // A draft's token exists but must not be exposed: it would hand out a live client URL for a
    // document the client is not meant to have seen yet. The test is the status rather than
    // `issueDate`, because a draft may already carry an issue date from the form and
    // `getPublicInvoice` in publicQueries.ts admits sent and paid invoices only — a link offered for
    // a draft would resolve to the "unavailable" panel. A revoked invoice has no token at all.
    publicPath: toInvoicePublicPath(invoice),
    publicLinkState: toPublicLinkState(invoice),
    lateFee,
    lineItems: rows.map(toInvoiceDetailLineItem),
    defaults
  }
}

// The fee itself comes off the invoice; when and under what terms it was charged comes off the
// audit entry, which is the only record of the policy as it stood that night. `audit_logs` is
// insert-only and one fee is charged per invoice, so the newest matching row is the charge — a later
// owner adjustment writes `invoice.late_fee.adjusted` and does not overwrite this one.
async function getInvoiceLateFee(invoice: {
  id: string
  lateFeeCents: number | null
  templateId: string | null
}): Promise<InvoiceLateFee | null> {
  const { id: invoiceId, lateFeeCents } = invoice

  if (lateFeeCents === null) return null

  const [applied] = await database
    .select({ createdAt: auditLogs.createdAt, metadata: auditLogs.metadata })
    .from(auditLogs)
    .where(
      and(eq(auditLogs.event, "invoice.late_fee.applied"), eq(auditLogs.targetEntityId, invoiceId))
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1)

  const origin = toLateFeeOrigin(applied?.metadata)

  return {
    feeCents: Number(lateFeeCents),
    appliedAt: applied?.createdAt ?? null,
    daysLate: origin?.daysLate ?? null,
    policy: origin?.policy ?? null,
    shownOnDocument: await documentLayoutPlaces("invoice", invoice.templateId, "invoice.lateFee")
  }
}

function toLateFeeOrigin(metadata: unknown): LateFeeAuditMetadata | null {
  const parsed = lateFeeAuditMetadataSchema.safeParse(metadata)

  return parsed.success ? parsed.data : null
}

// The two link fields are derived together so the path and the state can never disagree: a `live`
// state without a path, or a path on a `revoked` invoice, would each be a bug the card would render.
function toInvoicePublicPath(invoice: { status: InvoiceStatus; publicToken: string | null }) {
  if (invoice.status === "draft" || !invoice.publicToken) return null

  return `/i/${invoice.publicToken}`
}

function toPublicLinkState(invoice: {
  status: InvoiceStatus
  publicToken: string | null
}): PublicLinkState {
  if (invoice.status === "draft") return "unissued"

  return invoice.publicToken ? "live" : "revoked"
}

export async function getInvoiceForEdit(input: unknown): Promise<InvoiceFormData | null> {
  const parsed = invoiceIdSchema.safeParse(input)

  if (!parsed.success) return null

  const invoice = await database.query.invoices.findFirst({
    where: and(eq(invoices.id, parsed.data.id), isNull(invoices.deletedAt))
  })

  if (!invoice) return null

  const rows = await listInvoiceLineItems(invoice.id)

  return {
    id: invoice.id,
    number: invoice.number,
    status: invoice.status,
    currency: invoice.currency,
    templateId: invoice.templateId ?? "",
    issueDate: toDateInput(invoice.issueDate),
    dueDate: toDateInput(invoice.dueDate),
    notes: invoice.notes ?? "",
    discountKind: toDiscountKind(invoice.discountType),
    discountPercentage: toOptionalPlainDecimal(invoice.discountPercentage) ?? "",
    discountAmount: formatCentsForInput(invoice.discountAmountCents),
    lineItems: rows.map((row) => ({
      description: row.description,
      unit: row.unit ?? "",
      quantity: toPlainDecimal(row.quantity),
      unitPrice: formatCentsForInput(row.unitPriceCents),
      discountKind: toDiscountKind(row.discountType),
      discountPercentage: toOptionalPlainDecimal(row.discountPercentage) ?? "",
      discountAmount: formatCentsForInput(row.discountAmountCents),
      taxRateId: row.taxRateId ?? ""
    }))
  }
}

export async function getInvoiceEditorData(input: unknown): Promise<InvoiceEditorData | null> {
  const parsed = invoiceListParamsSchema.safeParse(input)

  if (!parsed.success) return null

  const project = await database.query.projects.findFirst({
    where: and(eq(projects.id, parsed.data.projectId), isNull(projects.deletedAt)),
    columns: { id: true, name: true }
  })

  if (!project) return null

  const [defaults, taxRateOptions, templateOptions] = await Promise.all([
    getInvoiceDefaults(),
    listInvoiceTaxRates(),
    listInvoiceTemplates()
  ])

  return {
    projectId: project.id,
    projectName: project.name,
    defaults,
    taxRates: taxRateOptions,
    templates: templateOptions
  }
}

// The proposal tables are read directly rather than through `@/features/proposals/server` because
// the shape needed here is invoice-specific: the "not yet invoiced" test is a lookup on
// `invoices.proposal_id`, which the proposals module has no reason to know about. Database schema is
// shared substrate, so this is a read of the substrate, not a reach into another feature's code
// (architecture.md, boundary rule).
export async function listConvertibleProposals(
  input: unknown
): Promise<ConvertibleProposalOption[]> {
  const parsed = invoiceListParamsSchema.safeParse(input)

  if (!parsed.success) return []

  const rows = await database
    .select({
      id: proposals.id,
      number: proposals.number,
      currency: proposals.currency,
      totalCents: proposals.totalCents,
      invoiceId: invoices.id
    })
    .from(proposals)
    .leftJoin(invoices, and(eq(invoices.proposalId, proposals.id), isNull(invoices.deletedAt)))
    .where(
      and(
        eq(proposals.projectId, parsed.data.projectId),
        eq(proposals.status, "accepted"),
        isNull(proposals.deletedAt)
      )
    )
    .orderBy(desc(proposals.issuedAt))

  return rows
    .filter((row) => row.invoiceId === null)
    .map((row) => ({
      id: row.id,
      number: row.number,
      currency: row.currency,
      totalCents: Number(row.totalCents)
    }))
}

export async function getProposalInvoiceSnapshot(
  proposalId: string
): Promise<ProposalInvoiceSnapshot | null> {
  const proposal = await database.query.proposals.findFirst({
    where: and(
      eq(proposals.id, proposalId),
      eq(proposals.status, "accepted"),
      isNull(proposals.deletedAt)
    )
  })

  if (!proposal) return null

  const rows = await database
    .select()
    .from(lineItems)
    .where(and(eq(lineItems.proposalId, proposal.id), isNull(lineItems.deletedAt)))
    .orderBy(asc(lineItems.position))

  return {
    id: proposal.id,
    projectId: proposal.projectId,
    // Read straight off the proposal rather than joined through its project: the proposal carries
    // its own `client_id`, and `fk_proposals_project_client` keeps the two in
    // agreement, so the join would only re-derive what the column already says.
    clientId: proposal.clientId,
    currency: proposal.currency,
    notes: proposal.notes,
    discountType: proposal.discountType,
    discountPercentage: proposal.discountPercentage,
    discountAmountCents:
      proposal.discountAmountCents === null ? null : Number(proposal.discountAmountCents),
    lineItems: rows.map((row) => ({
      description: row.description,
      unit: row.unit,
      quantity: row.quantity,
      unitPriceCents: row.unitPriceCents,
      discountType: row.discountType,
      discountPercentage: row.discountPercentage,
      discountAmountCents:
        row.discountAmountCents === null ? null : Number(row.discountAmountCents),
      taxRateId: row.taxRateId,
      taxPercentage: row.taxPercentageSnapshot
    }))
  }
}

// Every draft an appended line could legally join, carrying the client and currency the sheet
// narrows them by. A sent or paid invoice is never here: it is a document the client has already
// read, and appending to one would move a total they have seen — the same reason `isInvoiceEditable`
// refuses the editor. Narrowing happens in the sheet rather than here because the selection that
// decides it is assembled in the browser; features/invoices/billing.ts re-checks the chosen target
// against the confirmed selection anyway, so this list is a convenience and never a permission.
export async function listBillableTargetInvoices(): Promise<BillableTargetInvoice[]> {
  const rows = await database
    .select({
      id: invoices.id,
      number: invoices.number,
      clientId: invoices.clientId,
      currency: invoices.currency,
      totalCents: invoices.totalCents
    })
    .from(invoices)
    .where(and(eq(invoices.status, "draft"), isNull(invoices.deletedAt)))
    .orderBy(desc(invoices.createdAt))

  return rows.map((row) => ({
    id: row.id,
    number: row.number,
    clientId: row.clientId,
    currency: row.currency,
    totalCents: Number(row.totalCents)
  }))
}

export async function listInvoiceLineItems(invoiceId: string): Promise<LineItemRow[]> {
  return database
    .select()
    .from(lineItems)
    .where(and(eq(lineItems.invoiceId, invoiceId), isNull(lineItems.deletedAt)))
    .orderBy(asc(lineItems.position))
}

async function listInvoiceTaxRates(): Promise<InvoiceTaxRateOption[]> {
  const rows = await database
    .select({
      id: taxRates.id,
      name: taxRates.name,
      percentage: taxRates.percentage,
      isDefault: taxRates.isDefault
    })
    .from(taxRates)
    .where(isNull(taxRates.deletedAt))
    .orderBy(desc(taxRates.isDefault), asc(taxRates.name))

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    percentage: row.percentage,
    isDefault: row.isDefault
  }))
}

async function listInvoiceTemplates(): Promise<InvoiceTemplateOption[]> {
  const rows = await database
    .select({ id: templates.id, name: templates.name })
    .from(templates)
    .where(and(eq(templates.type, "invoice"), isNull(templates.deletedAt)))
    .orderBy(desc(templates.isDefault), asc(templates.name))

  return rows
}

async function selectInvoiceListRows(where: SQL | undefined): Promise<InvoiceListItem[]> {
  const credited = getInvoiceCreditedTotalsSubquery()

  const rows = await database
    .select({
      ...invoiceListColumns,
      creditedCents: sql<number>`coalesce(${credited.creditedCents}, 0)`
    })
    .from(invoices)
    .leftJoin(credited, eq(credited.invoiceId, invoices.id))
    .where(where)
    .orderBy(desc(invoices.createdAt))

  return rows.map((row) => ({
    ...row,
    totalCents: Number(row.totalCents),
    amountPaidCents: Number(row.amountPaidCents),
    creditedCents: Number(row.creditedCents)
  }))
}

function toInvoiceListItem(row: InvoiceListItem, defaultCurrency: string): InvoiceListItem {
  return {
    id: row.id,
    projectId: row.projectId,
    number: row.number,
    status: row.status,
    currency: row.currency ?? defaultCurrency,
    totalCents: row.totalCents,
    amountPaidCents: row.amountPaidCents,
    creditedCents: row.creditedCents,
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    paidAt: row.paidAt,
    createdAt: row.createdAt
  }
}

export function toInvoiceDetailLineItem(row: LineItemRow): InvoiceDetailLineItem {
  return {
    id: row.id,
    position: row.position,
    description: row.description,
    unit: row.unit ?? "",
    quantity: toPlainDecimal(row.quantity),
    unitPriceCents: row.unitPriceCents,
    discountPercentage: toOptionalPlainDecimal(row.discountPercentage),
    discountAmountCents: row.discountAmountCents === null ? null : Number(row.discountAmountCents),
    taxPercentage: toPlainDecimal(row.taxPercentageSnapshot),
    subtotalCents: Number(row.subtotalCents),
    taxAmountCents: Number(row.taxAmountCents),
    totalCents: Number(row.totalCents)
  }
}

function toDiscountKind(value: "percentage" | "fixed" | null): InvoiceDiscountKind {
  return value ?? "none"
}

function toDateInput(value: Date | null): string {
  return value ? value.toISOString().slice(0, 10) : ""
}

// Drops the zeros PostgreSQL pads a `numeric` with, so a page and an input show "1.5" for the "1.50"
// the column returns.
function toPlainDecimal(value: string): string {
  return normalizeDecimal(value) ?? value
}

function toOptionalPlainDecimal(value: string | null): string | null {
  return value === null ? null : toPlainDecimal(value)
}
