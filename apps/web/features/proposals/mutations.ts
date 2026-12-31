"use server"

import { and, eq, inArray, isNull, sql } from "drizzle-orm"

import { isSelectableCurrency, requireAmount } from "@remit/core"

import { t } from "@/lib/i18n/server"

import { writeAuditEntry, writeAuditEntryBestEffort } from "@/lib/audit"

import { enqueueJob } from "@/lib/jobs"
import { mintPublicToken } from "@/lib/publicToken"

import { database } from "@/database"
import { clients, lineItems, projects, proposals, settings, taxRates } from "@/database/schema"

import { isDocumentEmailConfigured } from "@/features/email/server"

import { emitProposalCreated, emitProposalSent, emitProposalUpdated } from "./events"
import {
  handleProposalActionError,
  requireProposalSend,
  requireProposalWrite,
  revalidateProposalPaths,
  type ProposalScope,
  toProposalAuditEntry,
  ExpectedProposalError
} from "./mutationContext"
import { getProposalForEdit } from "./queries"
import {
  createProposalSchema,
  proposalIdSchema,
  updateProposalSchema,
  type CreateProposalValues,
  type ProposalDiscountKind,
  type UpdateProposalValues
} from "./schemas"
import {
  calculateProposalLineTotals,
  calculateProposalTotal,
  calculateProposalValidUntil,
  canTransitionProposalStatus,
  formatProposalNumber,
  isProposalEditable,
  type ProposalDiscount,
  type ProposalLineItemInput
} from "./services"
import { type ProposalFormData } from "./types"

export type ProposalMutationResult = { data: { proposal: ProposalFormData } } | { error: string }

export type SendProposalResult = { data: { id: string; emailed: boolean } } | { error: string }

type ProposalDiscountColumns = {
  discountType: "percentage" | "fixed" | null
  discountPercentage: string | null
  discountAmountCents: number | null
}

type DiscountValues = {
  discountKind: ProposalDiscountKind
  discountPercentage: string | null
  discountAmount: string | null
}

type ProposalWriteValues = CreateProposalValues | UpdateProposalValues

const AUDIT_FIELDS = [
  "projectId",
  "clientId",
  "currency",
  "templateId",
  "validUntil",
  "notes",
  "discountKind"
] as const

export async function createProposal(input: unknown): Promise<ProposalMutationResult> {
  const gate = await requireProposalWrite()

  if ("error" in gate) return gate

  const parsed = createProposalSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  if (!isSelectableCurrency(parsed.data.currency)) {
    return { error: t("errors.currencyUnavailable", { currency: parsed.data.currency }) }
  }

  const { context } = gate

  try {
    const scope = await resolveProposalScope(parsed.data)

    const taxPercentages = await getTaxPercentages(parsed.data)
    const totals = calculateProposalTotal(
      toLineItemInputs(parsed.data, taxPercentages),
      parsed.data.currency,
      toDiscount(parsed.data, parsed.data.currency)
    )

    const proposalId = await database.transaction(async (transaction) => {
      const number = await claimProposalNumber(transaction)

      const [created] = await transaction
        .insert(proposals)
        .values({
          projectId: scope.projectId,
          clientId: scope.clientId,
          templateId: parsed.data.templateId,
          number,
          status: "draft",
          currency: parsed.data.currency,
          ...toDiscountColumns(parsed.data, parsed.data.currency),
          subtotalCents: totals.subtotalCents,
          discountAmountTotalCents: totals.discountAmountTotalCents,
          taxAmountCents: totals.taxAmountCents,
          totalCents: totals.totalCents,
          validUntil: parsed.data.validUntil,
          notes: emptyToNull(parsed.data.notes),
          // Minted here because send mints none, and a null token on an issued proposal means its
          // link was revoked (`publicLink.ts`). Nothing reads it back until `issuedAt` is set — see
          // the read model in queries.ts, which withholds the client path for an unissued proposal.
          publicToken: mintPublicToken()
        })
        .returning({ id: proposals.id })

      if (!created) throw new Error("Proposal insert returned no row")

      await writeProposalLineItems(transaction, created.id, parsed.data, taxPercentages)

      await writeAuditEntry(transaction, "proposal.created", {
        ...toProposalAuditEntry(context, created.id),
        metadata: {
          projectId: scope.projectId,
          clientId: scope.clientId,
          totalCents: totals.totalCents,
          currency: parsed.data.currency,
          lineItemCount: parsed.data.lineItems.length
        }
      })

      return created.id
    })

    await emitProposalCreated({
      proposalId,
      projectId: scope.projectId,
      clientId: scope.clientId,
      userId: context.userId
    })

    revalidateProposalPaths(scope, proposalId)

    return await loadProposalResult(proposalId)
  } catch (error) {
    return handleProposalActionError(error, {
      action: "createProposal",
      userId: context.userId,
      fallbackMessage: t("proposals.errors.createFailed")
    })
  }
}

export async function updateProposal(input: unknown): Promise<ProposalMutationResult> {
  const gate = await requireProposalWrite()

  if ("error" in gate) return gate

  const parsed = updateProposalSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existing = await database.query.proposals.findFirst({
      where: and(eq(proposals.id, parsed.data.id), isNull(proposals.deletedAt))
    })

    if (!existing) throw new ExpectedProposalError(t("proposals.errors.notFound"))

    if (!isProposalEditable(existing.status)) {
      throw new ExpectedProposalError(t("proposals.errors.notDraft"))
    }

    if (parsed.data.currency !== existing.currency && !isSelectableCurrency(parsed.data.currency)) {
      throw new ExpectedProposalError(
        t("errors.currencyUnavailable", { currency: parsed.data.currency })
      )
    }

    const scope = await resolveProposalScope(parsed.data)

    const taxPercentages = await getTaxPercentages(parsed.data)
    const totals = calculateProposalTotal(
      toLineItemInputs(parsed.data, taxPercentages),
      parsed.data.currency,
      toDiscount(parsed.data, parsed.data.currency)
    )
    const changedFields = getChangedProposalFields(existing, parsed.data, scope)

    await database.transaction(async (transaction) => {
      const [updated] = await transaction
        .update(proposals)
        .set({
          projectId: scope.projectId,
          clientId: scope.clientId,
          templateId: parsed.data.templateId,
          currency: parsed.data.currency,
          ...toDiscountColumns(parsed.data, parsed.data.currency),
          subtotalCents: totals.subtotalCents,
          discountAmountTotalCents: totals.discountAmountTotalCents,
          taxAmountCents: totals.taxAmountCents,
          totalCents: totals.totalCents,
          validUntil: parsed.data.validUntil,
          notes: emptyToNull(parsed.data.notes)
        })
        .where(
          and(
            eq(proposals.id, parsed.data.id),
            eq(proposals.status, "draft"),
            isNull(proposals.deletedAt)
          )
        )
        .returning({ id: proposals.id })

      if (!updated) throw new ExpectedProposalError(t("proposals.errors.notDraft"))

      // Hard delete rather than soft: `uq_line_items_proposal_position` does not exclude
      // soft-deleted rows, so a retained row would collide with the replacement at the same
      // position. A draft has never been shown to a client, so there is no history to preserve.
      await transaction.delete(lineItems).where(eq(lineItems.proposalId, parsed.data.id))

      await writeProposalLineItems(transaction, parsed.data.id, parsed.data, taxPercentages)

      await writeAuditEntry(transaction, "proposal.updated", {
        ...toProposalAuditEntry(context, existing.id),
        metadata: {
          projectId: scope.projectId,
          clientId: scope.clientId,
          changedFields,
          totalCents: totals.totalCents,
          currency: parsed.data.currency
        }
      })
    })

    await emitProposalUpdated({
      proposalId: existing.id,
      projectId: scope.projectId,
      clientId: scope.clientId,
      userId: context.userId,
      changedFields
    })

    // Both the old and the new parent, because an edit may have moved the proposal between them and
    // the page it left has to stop listing it.
    revalidateProposalPaths(
      { projectId: existing.projectId, clientId: existing.clientId },
      existing.id
    )
    revalidateProposalPaths(scope, existing.id)

    return await loadProposalResult(existing.id)
  } catch (error) {
    return handleProposalActionError(error, {
      action: "updateProposal",
      userId: context.userId,
      proposalId: parsed.data.id,
      fallbackMessage: t("proposals.errors.updateFailed")
    })
  }
}

export async function sendProposal(input: unknown): Promise<SendProposalResult> {
  const gate = await requireProposalSend()

  if ("error" in gate) return gate

  const parsed = proposalIdSchema.safeParse(input)

  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { context } = gate

  try {
    const existing = await database.query.proposals.findFirst({
      where: and(eq(proposals.id, parsed.data.id), isNull(proposals.deletedAt))
    })

    if (!existing) throw new ExpectedProposalError(t("proposals.errors.notFound"))

    const transition = canTransitionProposalStatus(existing.status, "sent")

    if (!transition.allowed)
      throw new ExpectedProposalError(t("proposals.errors.invalidTransition"))

    const lineItemCount = await countProposalLineItems(existing.id)

    if (lineItemCount === 0) {
      throw new ExpectedProposalError(t("proposals.validation.lineItemsRequired"))
    }

    const issuedAt = new Date()
    const validityDays = (await getProposalValidityDays()) ?? 0

    const [sent] = await database
      .update(proposals)
      .set({
        status: transition.nextStatus,
        issuedAt,
        // `lockedAt` stays null here on purpose: it is the moment an *accepted* proposal became
        // immutable, which the public acceptance route owns (`database/schema/proposals.ts` names
        // its one writer). Draft-only editing is enforced from `status`, so no read path depends on
        // it being set here.
        validUntil: existing.validUntil ?? calculateProposalValidUntil(issuedAt, validityDays)
      })
      .where(
        and(
          eq(proposals.id, parsed.data.id),
          eq(proposals.status, "draft"),
          isNull(proposals.deletedAt)
        )
      )
      .returning({
        id: proposals.id,
        projectId: proposals.projectId,
        clientId: proposals.clientId
      })

    if (!sent) throw new ExpectedProposalError(t("proposals.errors.invalidTransition"))

    // Never records `publicToken`: the audit trail is readable by anyone with database access, and
    // the token is a bearer credential for the public route (`security.md`).
    await writeAuditEntryBestEffort("proposal.sent", {
      ...toProposalAuditEntry(context, sent.id),
      metadata: {
        projectId: sent.projectId,
        clientId: sent.clientId,
        issuedAt: issuedAt.toISOString(),
        lineItemCount
      }
    })
    await emitProposalSent({
      proposalId: sent.id,
      projectId: sent.projectId,
      clientId: sent.clientId,
      userId: context.userId
    })
    // `email: true` chains the client's copy behind the render, so the mail always has a PDF to
    // attach (see the ordering note in `lib/jobs/types.ts`).
    await enqueueJob("proposal.pdf.render", { proposalId: sent.id, email: true })
    const emailed = await isDocumentEmailConfigured()

    revalidateProposalPaths(sent, sent.id)

    return { data: { id: sent.id, emailed } }
  } catch (error) {
    return handleProposalActionError(error, {
      action: "sendProposal",
      userId: context.userId,
      proposalId: parsed.data.id,
      fallbackMessage: t("proposals.errors.sendFailed")
    })
  }
}

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

// A single atomic increment rather than read-then-write: two concurrent creates that both read the
// same `next_proposal_number` would mint the same number and one would fail the unique index on
// `proposals.number`. The returned value is the counter *after* the bump, so the number this call
// owns is one below it.
async function claimProposalNumber(transaction: Transaction): Promise<string> {
  const [row] = await transaction
    .update(settings)
    .set({ nextProposalNumber: sql`${settings.nextProposalNumber} + 1` })
    .returning({
      nextNumber: settings.nextProposalNumber,
      prefix: settings.proposalPrefix,
      paddingWidth: settings.numberPaddingWidth
    })

  if (!row) throw new ExpectedProposalError(t("proposals.errors.updateFailed"))

  return formatProposalNumber({
    prefix: row.prefix,
    nextNumber: row.nextNumber - 1,
    paddingWidth: row.paddingWidth
  })
}

async function writeProposalLineItems(
  transaction: Transaction,
  proposalId: string,
  values: ProposalWriteValues,
  taxPercentages: Map<string, string>
): Promise<void> {
  const lineTotals = calculateProposalLineTotals(
    toLineItemInputs(values, taxPercentages),
    values.currency,
    toDiscount(values, values.currency)
  )

  await transaction.insert(lineItems).values(
    values.lineItems.map((item, index) => ({
      proposalId,
      taxRateId: item.taxRateId,
      position: index,
      description: item.description,
      unit: emptyToNull(item.unit),
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      ...toDiscountColumns(item, values.currency),
      // The percentage is copied onto the line, never joined at read time: editing the `tax_rates`
      // row later must not move the totals of a proposal the client has already seen.
      taxPercentageSnapshot: getTaxPercentage(item.taxRateId, taxPercentages),
      subtotalCents: lineTotals[index]?.subtotalCents ?? 0,
      taxAmountCents: lineTotals[index]?.taxAmountCents ?? 0,
      totalCents: lineTotals[index]?.totalCents ?? 0
    }))
  )
}

// The form may name a project, a client or both, but the stored proposal always has a client, and
// with a project it has to be the project's own: `fk_proposals_project_client` refuses any other
// pairing, and a raw foreign-key error is not something a user may ever see. The project's client is
// copied onto the row rather than left to a join because `chk_proposals_project_requires_client`
// demands it, and because the proposal outlives a hard-deleted project.
async function resolveProposalScope(values: ProposalWriteValues): Promise<ProposalScope> {
  const project = values.projectId
    ? await database.query.projects.findFirst({
        where: and(eq(projects.id, values.projectId), isNull(projects.deletedAt)),
        columns: { id: true, clientId: true }
      })
    : null

  if (values.projectId && !project) {
    throw new ExpectedProposalError(t("proposals.errors.projectNotFound"))
  }

  const client = values.clientId
    ? await database.query.clients.findFirst({
        where: and(eq(clients.id, values.clientId), isNull(clients.deletedAt)),
        columns: { id: true }
      })
    : null

  if (values.clientId && !client) {
    throw new ExpectedProposalError(t("proposals.errors.clientNotFound"))
  }

  if (project && client && project.clientId !== client.id) {
    throw new ExpectedProposalError(t("proposals.errors.clientProjectMismatch"))
  }

  return {
    projectId: project?.id ?? null,
    clientId: project?.clientId ?? client?.id ?? null
  }
}

async function getTaxPercentages(values: ProposalWriteValues): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      values.lineItems
        .map((item) => item.taxRateId)
        .filter((id): id is string => typeof id === "string")
    )
  ]

  if (ids.length === 0) return new Map()

  const rows = await database
    .select({ id: taxRates.id, percentage: taxRates.percentage })
    .from(taxRates)
    .where(and(inArray(taxRates.id, ids), isNull(taxRates.deletedAt)))

  if (rows.length !== ids.length) {
    throw new ExpectedProposalError(t("proposals.validation.taxRateInvalid"))
  }

  return new Map(rows.map((row) => [row.id, row.percentage]))
}

async function getProposalValidityDays(): Promise<number | null> {
  const row = await database.query.settings.findFirst({
    columns: { proposalValidityDays: true }
  })

  return row?.proposalValidityDays ?? null
}

async function countProposalLineItems(proposalId: string): Promise<number> {
  const rows = await database
    .select({ id: lineItems.id })
    .from(lineItems)
    .where(and(eq(lineItems.proposalId, proposalId), isNull(lineItems.deletedAt)))

  return rows.length
}

async function loadProposalResult(proposalId: string): Promise<ProposalMutationResult> {
  const proposal = await getProposalForEdit({ id: proposalId })

  if (!proposal) throw new ExpectedProposalError(t("proposals.errors.notFound"))

  return { data: { proposal } }
}

function toLineItemInputs(
  values: ProposalWriteValues,
  taxPercentages: Map<string, string>
): ProposalLineItemInput[] {
  return values.lineItems.map((item) => ({
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    discount: toDiscount(item, values.currency),
    taxPercentage: getTaxPercentage(item.taxRateId, taxPercentages)
  }))
}

function toDiscount(values: DiscountValues, currency: string): ProposalDiscount | null {
  if (values.discountKind === "percentage" && values.discountPercentage !== null) {
    return { type: "percentage", percentage: values.discountPercentage }
  }

  if (values.discountKind === "fixed" && values.discountAmount !== null) {
    return { type: "fixed", amountCents: requireAmount(values.discountAmount, currency) }
  }

  return null
}

function toDiscountColumns(values: DiscountValues, currency: string): ProposalDiscountColumns {
  const discount = toDiscount(values, currency)

  if (!discount) return { discountType: null, discountPercentage: null, discountAmountCents: null }

  if (discount.type === "percentage") {
    return {
      discountType: "percentage",
      discountPercentage: discount.percentage,
      discountAmountCents: null
    }
  }

  return {
    discountType: "fixed",
    discountPercentage: null,
    discountAmountCents: discount.amountCents
  }
}

function getTaxPercentage(taxRateId: string | null, taxPercentages: Map<string, string>): string {
  return taxRateId === null ? "0" : (taxPercentages.get(taxRateId) ?? "0")
}

function getChangedProposalFields(
  existing: typeof proposals.$inferSelect,
  next: ProposalWriteValues,
  scope: ProposalScope
): string[] {
  const existingValues = {
    projectId: existing.projectId,
    clientId: existing.clientId,
    currency: existing.currency,
    templateId: existing.templateId,
    validUntil: existing.validUntil,
    notes: existing.notes,
    discountKind: existing.discountType ?? "none"
  }

  const nextValues = {
    projectId: scope.projectId,
    clientId: scope.clientId,
    currency: next.currency,
    templateId: next.templateId,
    validUntil: next.validUntil,
    notes: emptyToNull(next.notes),
    discountKind: next.discountKind
  }

  return AUDIT_FIELDS.filter((field) => !isSameValue(existingValues[field], nextValues[field]))
}

function isSameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime()

  if (a instanceof Date || b instanceof Date) return false

  return (a ?? null) === (b ?? null)
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim()

  return trimmed.length > 0 ? trimmed : null
}
