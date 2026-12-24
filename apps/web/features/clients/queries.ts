import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type AnyColumn,
  type SQL
} from "drizzle-orm"

import { formatCentsForInput } from "@remit/core"

import { database } from "@/database"
import { clients, invoices, projects, recurringInvoices, uploads } from "@/database/schema"

import { listErasureBlockingContracts } from "./forget"
import {
  getClientCurrencySql,
  getClientInvoiceCountSubquery,
  getClientOutstandingSubquery
} from "./queryFragments"
import {
  clientIdSchema,
  parseClientListQuery,
  type ClientHealthValue,
  type ClientListQuery,
  type ClientSortField
} from "./schemas"
import {
  buildClientBillingTrend,
  getClientHealth,
  summarizeClients,
  type ClientBillingPoint,
  type ClientsSummary,
  type ClientSummaryRow
} from "./services"
import {
  type ClientDefaults,
  type ClientDetail,
  type ClientFilterOptions,
  type ClientFormData,
  type ClientListItem,
  type ClientListPageData,
  type ClientRelatedResourceCounts
} from "./types"

export type ClientListRow = {
  id: string
  name: string
  email: string
  imageStorageKey: string | null
  currency: string | null
  outstandingBalanceCents: number
  invoiceCount: number
  createdAt: Date
  deletedAt: Date | null
}

export type ClientOption = {
  id: string
  name: string
  currency: string
}

type ClientDetailRow = typeof clients.$inferSelect

// The detail read joins the image upload so the workspace can render it without a second query.
// `toClientFormData` takes the bare row and is called from `mutations.ts`'s `returning()`, which has
// no join, so the relation is optional here rather than part of `ClientDetailRow` itself.
type ClientDetailRowWithImage = ClientDetailRow & { image?: { path: string } | null }

const clientListColumns = {
  id: clients.id,
  name: clients.name,
  email: clients.email,
  imageStorageKey: uploads.path,
  currency: clients.currency,
  createdAt: clients.createdAt,
  deletedAt: clients.deletedAt
}

export async function getClientsPageData(input: unknown): Promise<ClientListPageData> {
  const query = parseClientListQuery(input)
  const defaults = await getClientDefaults()
  const [list, filterOptions, summary] = await Promise.all([
    listClients(query, defaults.defaultCurrency),
    getClientFilterOptions(defaults.defaultCurrency),
    getClientsSummary(defaults.defaultCurrency)
  ])

  return {
    clients: list.rows,
    rowCount: list.rowCount,
    summary,
    query,
    filterOptions,
    defaults
  }
}

export async function listClients(
  query: ClientListQuery,
  defaultCurrency = "EUR"
): Promise<{ rows: ClientListItem[]; rowCount: number }> {
  const outstanding = getClientOutstandingSubquery()
  const invoiceCounts = getClientInvoiceCountSubquery()

  const outstandingExpr = sql<number>`cast(coalesce(${outstanding.outstandingCents}, 0) as bigint)`
  const invoiceCountExpr = sql<number>`cast(coalesce(${invoiceCounts.invoiceCount}, 0) as int)`

  const currencyExpr = getClientCurrencySql(defaultCurrency)

  const whereClause = getClientListWhereClause(query, {
    outstandingExpr,
    invoiceCountExpr,
    currencyExpr
  })

  const sortColumns: Record<ClientSortField, AnyColumn | SQL> = {
    name: clients.name,
    currency: currencyExpr,
    joined: clients.createdAt,
    outstanding: outstandingExpr
  }

  const orderBy =
    query.sort.length > 0
      ? query.sort.map((item) =>
          item.desc ? desc(sortColumns[item.id]) : asc(sortColumns[item.id])
        )
      : [asc(clients.name), asc(clients.email)]

  const [rows, totalRows] = await Promise.all([
    database
      .select({
        ...clientListColumns,
        outstandingBalanceCents: outstandingExpr,
        invoiceCount: invoiceCountExpr
      })
      .from(clients)
      .leftJoin(uploads, eq(uploads.id, clients.imageUploadId))
      .leftJoin(outstanding, eq(outstanding.clientId, clients.id))
      .leftJoin(invoiceCounts, eq(invoiceCounts.clientId, clients.id))
      .where(whereClause)
      .orderBy(...orderBy)
      .limit(query.perPage)
      .offset((query.page - 1) * query.perPage),
    database
      .select({ value: count() })
      .from(clients)
      .leftJoin(outstanding, eq(outstanding.clientId, clients.id))
      .leftJoin(invoiceCounts, eq(invoiceCounts.clientId, clients.id))
      .where(whereClause)
  ])

  return {
    rows: rows.map((row) => toClientListItem(row, defaultCurrency)),
    rowCount: totalRows[0]?.value ?? 0
  }
}

async function getClientsSummary(defaultCurrency = "EUR"): Promise<ClientsSummary> {
  const outstanding = getClientOutstandingSubquery()
  const invoiceCounts = getClientInvoiceCountSubquery()

  const rows = await database
    .select({
      currency: clients.currency,
      createdAt: clients.createdAt,
      outstandingBalanceCents: sql<number>`cast(coalesce(${outstanding.outstandingCents}, 0) as bigint)`,
      invoiceCount: sql<number>`cast(coalesce(${invoiceCounts.invoiceCount}, 0) as int)`
    })
    .from(clients)
    .leftJoin(outstanding, eq(outstanding.clientId, clients.id))
    .leftJoin(invoiceCounts, eq(invoiceCounts.clientId, clients.id))
    .where(isNull(clients.deletedAt))

  const summaryRows: ClientSummaryRow[] = rows.map((row) => ({
    currency: row.currency ?? defaultCurrency,
    createdAt: row.createdAt,
    outstandingBalanceCents: Number(row.outstandingBalanceCents),
    invoiceCount: Number(row.invoiceCount)
  }))

  return summarizeClients(summaryRows, new Date())
}

export async function getClientFilterOptions(
  defaultCurrency: string
): Promise<ClientFilterOptions> {
  const currency = getClientCurrencySql(defaultCurrency).as("resolved_currency")

  const rows = await database
    .selectDistinct({ currency })
    .from(clients)
    .where(isNull(clients.deletedAt))
    .orderBy(asc(currency))

  return {
    currencies: rows.map((row) => row.currency)
  }
}

export async function getClientDefaults(): Promise<ClientDefaults> {
  const row = await database.query.settings.findFirst({
    columns: {
      defaultCurrency: true,
      defaultLocale: true
    }
  })

  return {
    defaultCurrency: row?.defaultCurrency ?? "EUR",
    defaultLocale: row?.defaultLocale ?? "en"
  }
}

export async function getClientDetail(input: unknown): Promise<ClientDetail | null> {
  const parsed = clientIdSchema.safeParse(input)

  if (!parsed.success) return null

  const [client, defaults] = await Promise.all([
    database.query.clients.findFirst({
      where: and(eq(clients.id, parsed.data.id), isNull(clients.deletedAt)),
      with: { image: { columns: { path: true } } }
    }),
    getClientDefaults()
  ])

  if (!client) return null

  const now = new Date()

  const [outstandingBalanceCents, relatedResources, billingTrend, erasureBlockingContracts] =
    await Promise.all([
      getOutstandingBalanceCents(client.id),
      getClientRelatedResourceCounts(client.id),
      getClientBillingTrend(client.id, now),
      listErasureBlockingContracts(client.id)
    ])

  return toClientDetail({
    row: client,
    outstandingBalanceCents,
    relatedResources,
    billingTrend,
    erasureBlockingContracts,
    defaultCurrency: defaults.defaultCurrency
  })
}

export async function getClient(input: unknown): Promise<ClientOption | null> {
  const parsed = clientIdSchema.safeParse(input)

  if (!parsed.success) return null

  const [row, defaults] = await Promise.all([
    database.query.clients.findFirst({
      where: and(eq(clients.id, parsed.data.id), isNull(clients.deletedAt)),
      columns: { id: true, name: true, currency: true }
    }),
    getClientDefaults()
  ])

  if (!row) return null

  return { id: row.id, name: row.name, currency: row.currency ?? defaults.defaultCurrency }
}

export async function listClientOptions(): Promise<ClientOption[]> {
  const [rows, defaults] = await Promise.all([
    database
      .select({ id: clients.id, name: clients.name, currency: clients.currency })
      .from(clients)
      .where(isNull(clients.deletedAt))
      .orderBy(asc(clients.name)),
    getClientDefaults()
  ])

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    currency: row.currency ?? defaults.defaultCurrency
  }))
}

export async function getClientForEdit(input: unknown): Promise<ClientFormData | null> {
  const parsed = clientIdSchema.safeParse(input)

  if (!parsed.success) return null

  const [row, defaults] = await Promise.all([
    database.query.clients.findFirst({
      where: and(eq(clients.id, parsed.data.id), isNull(clients.deletedAt))
    }),
    getClientDefaults()
  ])

  return row ? toClientFormData(row, row.currency ?? defaults.defaultCurrency) : null
}

export function toClientFormData(row: ClientDetailRow, currency: string): ClientFormData {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone ?? "",
    currency,
    storedCurrency: row.currency,
    locale: row.locale ?? "",
    taxId: row.taxId ?? "",
    addressLine1: row.addressLine1 ?? "",
    addressLine2: row.addressLine2 ?? "",
    city: row.city ?? "",
    state: row.state ?? "",
    postalCode: row.postalCode ?? "",
    country: row.country ?? "",
    notes: row.notes ?? "",
    website: row.website ?? "",
    defaultHourlyRate: formatCentsForInput(row.defaultHourlyRateCents, currency)
  }
}

type ClientListExpressions = {
  outstandingExpr: SQL<number>
  invoiceCountExpr: SQL<number>
  currencyExpr: SQL<string>
}

function getClientListWhereClause(
  query: ClientListQuery,
  { outstandingExpr, invoiceCountExpr, currencyExpr }: ClientListExpressions
): SQL | undefined {
  const conditions: SQL[] = []

  if (query.status === "active") conditions.push(isNull(clients.deletedAt))
  if (query.status === "deleted") conditions.push(isNotNull(clients.deletedAt))

  if (query.search) {
    const searchPattern = `%${query.search}%`
    const searchCondition = or(
      ilike(clients.name, searchPattern),
      ilike(clients.email, searchPattern)
    )

    if (searchCondition) conditions.push(searchCondition)
  }

  if (query.currencies.length > 0) conditions.push(inArray(currencyExpr, query.currencies))

  const healthCondition = getClientHealthCondition(query.healths, outstandingExpr, invoiceCountExpr)

  if (healthCondition) conditions.push(healthCondition)

  if (query.outstandingMin !== null) conditions.push(gte(outstandingExpr, query.outstandingMin))
  if (query.outstandingMax !== null) conditions.push(lte(outstandingExpr, query.outstandingMax))

  if (query.joinedFrom) conditions.push(gte(clients.createdAt, query.joinedFrom))
  if (query.joinedTo) conditions.push(lte(clients.createdAt, query.joinedTo))

  return and(...conditions)
}

// These three branches are the SQL restatement of `getClientHealth` in services/clientHealth.ts and
// must keep matching it: the service decides the badge a row displays, this decides which rows the
// health filter returns, and a divergence shows up as a client filtered into a bucket its own badge
// contradicts. Filtering cannot call the service because the predicate has to run in the database.
function getClientHealthCondition(
  healths: ClientHealthValue[],
  outstandingExpr: SQL<number>,
  invoiceCountExpr: SQL<number>
): SQL | undefined {
  if (healths.length === 0) return undefined

  const parts: SQL[] = []

  for (const health of healths) {
    if (health === "owing") {
      parts.push(gt(outstandingExpr, 0))

      continue
    }

    if (health === "settled") {
      const condition = and(eq(outstandingExpr, 0), gt(invoiceCountExpr, 0))

      if (condition) parts.push(condition)

      continue
    }

    const condition = and(eq(outstandingExpr, 0), eq(invoiceCountExpr, 0))

    if (condition) parts.push(condition)
  }

  return parts.length > 0 ? or(...parts) : undefined
}

// The same per-client subquery the list and the summary join (`queryFragments.ts`), so the detail
// page, the list row and the summary band cannot quote one client two balances.
async function getOutstandingBalanceCents(clientId: string): Promise<number> {
  const outstanding = getClientOutstandingSubquery()

  const [row] = await database
    .select({
      outstandingBalanceCents: sql<number>`cast(coalesce(${outstanding.outstandingCents}, 0) as bigint)`
    })
    .from(clients)
    .leftJoin(outstanding, eq(outstanding.clientId, clients.id))
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))

  return Number(row?.outstandingBalanceCents ?? 0)
}

async function getClientBillingTrend(clientId: string, now: Date): Promise<ClientBillingPoint[]> {
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1))

  const [invoiceRows, projectRows, recurringRows] = await Promise.all([
    database
      .select({ createdAt: invoices.createdAt, totalCents: invoices.totalCents })
      .from(invoices)
      .where(
        and(
          eq(invoices.clientId, clientId),
          isNull(invoices.deletedAt),
          gte(invoices.createdAt, windowStart)
        )
      ),
    database
      .select({ createdAt: projects.createdAt })
      .from(projects)
      .where(
        and(
          eq(projects.clientId, clientId),
          isNull(projects.deletedAt),
          gte(projects.createdAt, windowStart)
        )
      ),
    database
      .select({ createdAt: recurringInvoices.createdAt })
      .from(recurringInvoices)
      .where(
        and(
          eq(recurringInvoices.clientId, clientId),
          isNull(recurringInvoices.deletedAt),
          gte(recurringInvoices.createdAt, windowStart)
        )
      )
  ])

  return buildClientBillingTrend(
    {
      invoices: invoiceRows.map((row) => ({
        createdAt: row.createdAt,
        totalCents: Number(row.totalCents)
      })),
      projects: projectRows,
      recurringInvoices: recurringRows
    },
    now
  )
}

async function getClientRelatedResourceCounts(
  clientId: string
): Promise<ClientRelatedResourceCounts> {
  const [projectCountRows, invoiceCountRows, recurringInvoiceCountRows] = await Promise.all([
    database
      .select({ value: count() })
      .from(projects)
      .where(and(eq(projects.clientId, clientId), isNull(projects.deletedAt))),
    database
      .select({ value: count() })
      .from(invoices)
      .where(and(eq(invoices.clientId, clientId), isNull(invoices.deletedAt))),
    database
      .select({ value: count() })
      .from(recurringInvoices)
      .where(and(eq(recurringInvoices.clientId, clientId), isNull(recurringInvoices.deletedAt)))
  ])

  return {
    projects: projectCountRows[0]?.value ?? 0,
    invoices: invoiceCountRows[0]?.value ?? 0,
    recurringInvoices: recurringInvoiceCountRows[0]?.value ?? 0
  }
}

function toClientListItem(row: ClientListRow, defaultCurrency: string): ClientListItem {
  const outstandingBalanceCents = Number(row.outstandingBalanceCents)
  const invoiceCount = Number(row.invoiceCount)

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    imageStorageKey: row.imageStorageKey,
    currency: row.currency ?? defaultCurrency,
    outstandingBalanceCents,
    invoiceCount,
    health: getClientHealth({ outstandingBalanceCents, invoiceCount }),
    createdAt: row.createdAt,
    deletedAt: row.deletedAt
  }
}

type ToClientDetailInput = {
  row: ClientDetailRowWithImage
  outstandingBalanceCents: number
  relatedResources: ClientRelatedResourceCounts
  billingTrend: ClientBillingPoint[]
  erasureBlockingContracts: string[]
  defaultCurrency: string
}

function toClientDetail({
  row,
  outstandingBalanceCents,
  relatedResources,
  billingTrend,
  erasureBlockingContracts,
  defaultCurrency
}: ToClientDetailInput): ClientDetail {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone ?? "",
    website: row.website ?? "",
    taxId: row.taxId ?? "",
    currency: row.currency ?? defaultCurrency,
    address: {
      line1: row.addressLine1 ?? "",
      line2: row.addressLine2 ?? "",
      city: row.city ?? "",
      state: row.state ?? "",
      postalCode: row.postalCode ?? "",
      country: row.country ?? ""
    },
    notes: row.notes ?? "",
    imageStorageKey: row.image?.path ?? null,
    portalPath: row.portalToken ? `/s/${row.portalToken}` : null,
    outstandingBalanceCents,
    health: getClientHealth({
      outstandingBalanceCents,
      invoiceCount: relatedResources.invoices
    }),
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    relatedResources,
    billingTrend,
    erasureBlockingContracts
  }
}
