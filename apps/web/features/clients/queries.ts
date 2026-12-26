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
  not,
  or,
  sql,
  type AnyColumn,
  type SQL
} from "drizzle-orm"

import { formatCentsForInput } from "@remit/core"

import { database } from "@/database"
import { toMajorUnitsSql } from "@/database/majorUnits"
import { clients, invoices, projects, recurringInvoices, uploads } from "@/database/schema"

import { listErasureBlockingContracts } from "./forget"
import {
  getClientCurrencySql,
  getClientInvoiceCountSubquery,
  getClientOutstandingSubquery,
  getOwingClientsSubquery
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
  type ClientBalanceRow,
  type ClientBillingPoint,
  type ClientsSummary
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
  isOwing: boolean
  invoiceCount: number
  createdAt: Date
  deletedAt: Date | null
}

export type ClientOption = {
  id: string
  name: string
  currency: string
}

type ClientBalance = Omit<ClientBalanceRow, "clientId">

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
    getClientsSummary()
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
  const owingClients = getOwingClientsSubquery()
  const invoiceCounts = getClientInvoiceCountSubquery()

  const currencyExpr = getClientCurrencySql(defaultCurrency)
  const outstandingExpr = sql<number>`cast(coalesce(${outstanding.outstandingCents}, 0) as bigint)`
  const outstandingMajorUnits = toMajorUnitsSql(outstandingExpr, currencyExpr)
  const isOwingExpr = sql<boolean>`(${isNotNull(owingClients.clientId)})`
  const invoiceCountExpr = sql<number>`cast(coalesce(${invoiceCounts.invoiceCount}, 0) as int)`

  // The balance of a client is what it owes in its own currency, so this finds at most one row.
  const isOwnBalance = and(
    eq(outstanding.clientId, clients.id),
    eq(outstanding.currency, currencyExpr)
  )

  const whereClause = getClientListWhereClause(query, {
    outstandingMajorUnits,
    isOwingExpr,
    invoiceCountExpr,
    currencyExpr
  })

  const sortColumns: Record<ClientSortField, AnyColumn | SQL> = {
    name: clients.name,
    currency: currencyExpr,
    joined: clients.createdAt,
    outstanding: outstandingMajorUnits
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
        isOwing: isOwingExpr,
        invoiceCount: invoiceCountExpr
      })
      .from(clients)
      .leftJoin(uploads, eq(uploads.id, clients.imageUploadId))
      .leftJoin(outstanding, isOwnBalance)
      .leftJoin(owingClients, eq(owingClients.clientId, clients.id))
      .leftJoin(invoiceCounts, eq(invoiceCounts.clientId, clients.id))
      .where(whereClause)
      .orderBy(...orderBy)
      .limit(query.perPage)
      .offset((query.page - 1) * query.perPage),
    database
      .select({ value: count() })
      .from(clients)
      .leftJoin(outstanding, isOwnBalance)
      .leftJoin(owingClients, eq(owingClients.clientId, clients.id))
      .leftJoin(invoiceCounts, eq(invoiceCounts.clientId, clients.id))
      .where(whereClause)
  ])

  return {
    rows: rows.map((row) => toClientListItem(row, defaultCurrency)),
    rowCount: totalRows[0]?.value ?? 0
  }
}

async function getClientsSummary(): Promise<ClientsSummary> {
  const outstanding = getClientOutstandingSubquery()
  const invoiceCounts = getClientInvoiceCountSubquery()

  const [clientRows, balanceRows] = await Promise.all([
    database
      .select({
        id: clients.id,
        createdAt: clients.createdAt,
        invoiceCount: sql<number>`cast(coalesce(${invoiceCounts.invoiceCount}, 0) as int)`
      })
      .from(clients)
      .leftJoin(invoiceCounts, eq(invoiceCounts.clientId, clients.id))
      .where(isNull(clients.deletedAt)),
    database
      .select({
        clientId: clients.id,
        currency: outstanding.currency,
        outstandingCents: outstanding.outstandingCents
      })
      .from(clients)
      .innerJoin(outstanding, eq(outstanding.clientId, clients.id))
      .where(isNull(clients.deletedAt))
  ])

  return summarizeClients(
    {
      clients: clientRows.map((row) => ({ ...row, invoiceCount: Number(row.invoiceCount) })),
      balances: balanceRows.map((row) => ({
        ...row,
        outstandingCents: Number(row.outstandingCents)
      }))
    },
    new Date()
  )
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
  const currency = client.currency ?? defaults.defaultCurrency

  const [balances, relatedResources, billingTrend, erasureBlockingContracts] = await Promise.all([
    listClientBalances(client.id),
    getClientRelatedResourceCounts(client.id),
    getClientBillingTrend({ clientId: client.id, currency }, now),
    listErasureBlockingContracts(client.id)
  ])

  return toClientDetail({
    row: client,
    currency,
    balances,
    relatedResources,
    billingTrend,
    erasureBlockingContracts
  })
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
  outstandingMajorUnits: SQL<string>
  isOwingExpr: SQL<boolean>
  invoiceCountExpr: SQL<number>
  currencyExpr: SQL<string>
}

function getClientListWhereClause(
  query: ClientListQuery,
  { outstandingMajorUnits, isOwingExpr, invoiceCountExpr, currencyExpr }: ClientListExpressions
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

  const healthCondition = getClientHealthCondition(query.healths, isOwingExpr, invoiceCountExpr)

  if (healthCondition) conditions.push(healthCondition)

  if (query.outstandingMin !== null) {
    conditions.push(gte(outstandingMajorUnits, query.outstandingMin))
  }
  if (query.outstandingMax !== null) {
    conditions.push(lte(outstandingMajorUnits, query.outstandingMax))
  }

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
  isOwingExpr: SQL<boolean>,
  invoiceCountExpr: SQL<number>
): SQL | undefined {
  if (healths.length === 0) return undefined

  const parts: SQL[] = []

  for (const health of healths) {
    if (health === "owing") {
      parts.push(isOwingExpr)

      continue
    }

    if (health === "settled") {
      const condition = and(not(isOwingExpr), gt(invoiceCountExpr, 0))

      if (condition) parts.push(condition)

      continue
    }

    const condition = and(not(isOwingExpr), eq(invoiceCountExpr, 0))

    if (condition) parts.push(condition)
  }

  return parts.length > 0 ? or(...parts) : undefined
}

// The same subquery the list and the summary join (`queryFragments.ts`), so the detail page, the
// list row and the summary band cannot quote one client two balances.
async function listClientBalances(clientId: string): Promise<ClientBalance[]> {
  const outstanding = getClientOutstandingSubquery()

  const rows = await database
    .select({ currency: outstanding.currency, outstandingCents: outstanding.outstandingCents })
    .from(outstanding)
    .where(eq(outstanding.clientId, clientId))

  return rows.map((row) => ({ ...row, outstandingCents: Number(row.outstandingCents) }))
}

async function getClientBillingTrend(
  { clientId, currency }: { clientId: string; currency: string },
  now: Date
): Promise<ClientBillingPoint[]> {
  const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1))

  const [invoiceRows, projectRows, recurringRows] = await Promise.all([
    database
      .select({
        createdAt: invoices.createdAt,
        currency: invoices.currency,
        totalCents: invoices.totalCents
      })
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
      currency,
      invoices: invoiceRows.map((row) => ({ ...row, totalCents: Number(row.totalCents) })),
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
  const invoiceCount = Number(row.invoiceCount)

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    imageStorageKey: row.imageStorageKey,
    currency: row.currency ?? defaultCurrency,
    outstandingBalanceCents: Number(row.outstandingBalanceCents),
    invoiceCount,
    health: getClientHealth({ isOwing: row.isOwing, invoiceCount }),
    createdAt: row.createdAt,
    deletedAt: row.deletedAt
  }
}

type ToClientDetailInput = {
  row: ClientDetailRowWithImage
  currency: string
  balances: ClientBalance[]
  relatedResources: ClientRelatedResourceCounts
  billingTrend: ClientBillingPoint[]
  erasureBlockingContracts: string[]
}

function toClientDetail({
  row,
  currency,
  balances,
  relatedResources,
  billingTrend,
  erasureBlockingContracts
}: ToClientDetailInput): ClientDetail {
  const ownBalance = balances.find((balance) => balance.currency === currency)

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone ?? "",
    website: row.website ?? "",
    taxId: row.taxId ?? "",
    currency,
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
    outstandingBalanceCents: ownBalance?.outstandingCents ?? 0,
    health: getClientHealth({
      isOwing: balances.some((balance) => balance.outstandingCents > 0),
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
