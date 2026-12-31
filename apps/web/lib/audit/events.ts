import { type AuditMetadataObject } from "./metadata"

type AmountKey<TKey> = TKey extends string
  ? Lowercase<TKey> extends `${string}cents` | `${string}amount`
    ? TKey
    : never
  : never

// The keys of the amounts that have no `currency: string` beside them in the same object, through
// arrays, nested objects and each member of a union. The members are read one by one: compared as a
// whole, a union passes when the member with the amount is assignable to one without it. A type
// cannot tell an amount from a count, so an amount is known by its key and one named otherwise
// passes. Nothing inside a record open to any key, such as `Counts`, is checked, at any depth.
type AmountWithoutCurrency<TValue> = TValue extends readonly (infer TItem)[]
  ? AmountWithoutCurrency<TItem>
  : TValue extends object
    ? string extends keyof TValue
      ? never
      : | (TValue extends { currency: string } ? never : AmountKey<keyof TValue>)
        | { [TKey in keyof TValue]-?: AmountWithoutCurrency<TValue[TKey]> }[keyof TValue]
    : never

// The key of the refusal is one no event declares, so nothing satisfies it and the compiler's error
// says what is missing.
type RequireCurrency<TValue> = [AmountWithoutCurrency<TValue>] extends [never]
  ? unknown
  : { currencyMissingBeside: AmountWithoutCurrency<TValue> }

// Fails the compiler when an entry carries something the metadata validator would refuse at run
// time: a `Date`, `undefined`, or anything else that is not JSON. It also fails on an amount with no
// currency beside it, which the validator does not check (`audit-trail` spec, D5).
export type AuditEventCatalog<
  TCatalog extends Record<string, AuditMetadataObject | null> & {
    [TEvent in keyof TCatalog]: RequireCurrency<TCatalog[TEvent]>
  }
> = TCatalog

type ChangedFields = { changedFields: readonly string[] }

type Parents = { projectId: string | null; clientId: string | null }

type SoftDeleted = { softDeleted: true }

type Counts = Readonly<Record<string, number>>

type LinkRotated = { previousState: "live" | "none" }

type StatusChange = { from: string; to: string }

type PdfRendered = { uploadId: string }

type Failure = { reason: string }

type SettingsSecrets = ChangedFields & { secretFieldsChanged: readonly string[] }

type ArtifactsExpired = { expiredCount: number; storageObjects: number }

type RetentionPolicy = { retentionTrashDays: number | null; retentionFinancialDays: number | null }

// Where a limit refused: the route of a Remit-owned limit, or the request path of one Better Auth
// applies itself.
export type RateLimitTripLocation = { route: string } | { path: string }

type RateLimitTrip = RateLimitTripLocation & { suppressedSincePreviousEntry: number }

type DocumentEmailSent = { occasion: string; pdfAttached: boolean }

type InvoiceFromBilling = Parents & {
  timeEntryCount: number
  expenseCount: number
  lineItemCount: number
}

type RecurringSchedule = {
  clientId: string
  projectId: string | null
  cadence: string
  autoSend: boolean
  isRetainer: boolean
  lineItemCount: number
}

type PaymentAmounts = {
  invoiceId: string
  amountCents: number
  amountPaidCents: number
  currency: string
}

type PaymentWrite = PaymentAmounts & { method: string; settled: boolean }

type ProposalResponse = { projectId: string | null; action: string }

type ReportFilters = {
  from: string | null
  to: string | null
  clientId: string | null
  projectId: string | null
  taxRateId: string | null
}

// A search the user typed is recorded only as having been made, the rule `toAuditArguments` in
// `features/mcp/services/toolAudit.ts` follows for the assistant, and a category filter only as
// having been set: a category is typed text too (`expenses.category`).
type ExpenseFilters = {
  searched: boolean
  filteredByCategory: boolean
  status: string | null
  projectIds: readonly string[]
  clientIds: readonly string[]
  currencies: readonly string[]
  rebillable: readonly string[]
  invoiced: readonly string[]
  spentFrom: string | null
  spentTo: string | null
}

type KeyRotationOperation = { operationId: string }

type RestoreOperation = { operationId: string; archivePath: string }

type RestoreCheckpoint = { sealNo: string; chainHash: string }

// The pre-restore trail written again after the database it was first written to was replaced
// (`scripts/core/restore/auditTrail.ts`, `replayPreRestoreAuditTrail`).
type Replayable<TMetadata extends AuditMetadataObject> =
  TMetadata | (TMetadata & { replayedAfterDatabaseRestore: true })

// The typed catalog of every audit event and the metadata it carries, mirroring `JobMap` in
// `lib/jobs/types.ts`. `null` is an event that carries none. Metadata holds ids, counts, flags,
// closed values and technical values such as the host paths a host command records
// (`data-classification` D11): never an email, a name, an uploaded file's name or text a person
// typed, because an insert-only row cannot be pseudonymized when the person it names is erased.
// An amount has the ISO 4217 code of the record it belongs to beside it, as `currency`, because the
// row outlives that record and can never be corrected.
export type AuditEventMap = AuditEventCatalog<{
  "auth.login.password_verified": null
  "auth.login.succeeded": null
  "auth.login.failed": { stage: "password" | "second_factor" }
  "auth.password.changed": null
  "auth.totp.reconfigure_started": null
  "auth.totp.reconfigured": null
  "auth.totp.disable_refused": { suppressedSincePreviousEntry: number }
  "auth.backup_code.consumed": null
  "auth.backup_codes.regenerated": null
  "auth.password_reset.email_requested": null
  "auth.password_reset.cli_issued": { previousMustChangePassword: boolean }
  "auth.rate_limit.tripped": RateLimitTrip

  "team.member.invited": { role: string; emailDelivered: boolean }
  "team.member.role_changed": StatusChange
  "team.member.removed": { role: string; sessionsRevoked: boolean }
  "team.invitation.accepted": { role: string }
  "team.invitation.canceled": { role: string }

  "api_token.created": { scopes: readonly string[]; expiresAt: string | null }
  "api_token.revoked": Record<string, never>
  "mcp.tool.called": {
    tool: string
    arguments: AuditMetadataObject
    outcome: "returned" | "not_found" | "failed"
    resultCount: number
  }

  "client.created": ChangedFields
  "client.updated": ChangedFields
  "client.deleted": SoftDeleted
  "client.restored": { portalLink: "none" }
  "client.forgotten": { deletedCounts: Counts; storageObjects: number }
  "client.portal_link.rotated": LinkRotated
  "client.portal_link.revoked": Record<string, never>
  "client_contact.created": { clientId: string }
  "client_contact.updated": { clientId: string; isPrimary: boolean }
  "client_contact.primary_changed": { clientId: string }
  "client_contact.deleted": { clientId: string } & SoftDeleted
  "client_contact.restored": { clientId: string }

  "lead.created": ChangedFields & { status: string }
  "lead.updated": ChangedFields
  "lead.stage_changed": StatusChange
  "lead.converted": { clientId: string }
  "lead.deleted": SoftDeleted
  "lead.restored": Record<string, never>

  "project.created": ChangedFields & { status: string }
  "project.updated": ChangedFields
  "project.status_changed": StatusChange
  "project.deleted": SoftDeleted
  "project.restored": { clientId: string | null }

  "task.created": { projectId: string; status: string }
  "task.updated":
    | ({ projectId: string } & ChangedFields)
    | { projectId: string; reordered: true; toIndex: number }
  "task.status_changed": { projectId: string } & StatusChange
  "task.deleted": { projectId: string } & SoftDeleted
  "task.restored": { projectId: string }

  "time_entry.created": {
    projectId: string
    taskId: string | null
    durationSeconds: number
    rateSource: string
  }
  "time_entry.updated": {
    projectId: string
    taskId: string | null
    durationSeconds: number
    rateSource: string
  }
  "time_entry.timer_started": { projectId: string; taskId: string | null; rateSource: string }
  "time_entry.timer_stopped": { projectId: string; durationSeconds: number }
  "time_entry.deleted": { projectId: string } & SoftDeleted
  "time_entry.restored": { projectId: string }

  "expense.created": Parents & {
    amountCents: number
    currency: string
    rebillable: boolean
    hasReceipt: boolean
  }
  "expense.updated": Parents & {
    amountCents: number
    currency: string
    rebillable: boolean
    receiptChanged: boolean
  }
  "expense.deleted": Parents & SoftDeleted
  "expense.restored": Parents
  "expense.exported": { rowCount: number; exportedAt: string; filters: ExpenseFilters }

  "attachment.added": { attachmentId: string; mimeType: string; sizeBytes: number }
  "attachment.removed": { mimeType: string; sizeBytes: number }
  "activity.deleted": { entityType: string; entityId: string; action: string }

  "proposal.created": Parents & { totalCents: number; currency: string; lineItemCount: number }
  "proposal.updated": Parents & ChangedFields & { totalCents: number; currency: string }
  "proposal.sent": Parents & { issuedAt: string; lineItemCount: number }
  "proposal.deleted": Parents & SoftDeleted & { status: string }
  "proposal.restored": Parents & { status: string }
  "proposal.public_link.rotated": Parents & LinkRotated
  "proposal.public_link.revoked": Parents
  "proposal.otp.requested":
    | (ProposalResponse & { delivered: true })
    | (ProposalResponse & { delivered: false; reason: "recipient_mismatch" })
  "proposal.accepted": ProposalResponse & { otpId: string; respondedAt: string }
  "proposal.rejected": ProposalResponse & { otpId: string; respondedAt: string }
  "proposal.pdf_rendered": PdfRendered
  "proposal.pdf_render_failed": Failure
  "proposal.email_sent": DocumentEmailSent

  "contract.created":
    (Parents & { blockCount: number }) | (Parents & { proposalId: string; blockCount: number })
  "contract.updated": Parents & ChangedFields
  "contract.sent": Parents & { issuedAt: string; blockCount: number }
  "contract.signed": Parents & { signatureId: string; signedAt: string }
  "contract.terminated": { previousStatus: string; terminatedAt: string }
  "contract.deleted": Parents & SoftDeleted & { status: string }
  "contract.restored": Parents & { status: string }
  "contract.public_link.rotated": Parents & LinkRotated
  "contract.public_link.revoked": Parents
  "contract.pdf_rendered": PdfRendered
  "contract.signed_pdf_rendered": PdfRendered & { signatureId: string }
  "contract.pdf_render_failed": Failure
  "contract.email_sent": DocumentEmailSent

  "invoice.created":
    | InvoiceFromBilling
    | (Parents & { totalCents: number; currency: string; lineItemCount: number })
    | (Parents & {
        proposalId: string
        totalCents: number
        currency: string
        lineItemCount: number
      })
  "invoice.updated":
    InvoiceFromBilling | (Parents & ChangedFields & { totalCents: number; currency: string })
  "invoice.sent": Parents & { issueDate: string; dueDate: string; lineItemCount: number }
  "invoice.paid": Parents & { paymentId: string }
  "invoice.deleted": Parents & SoftDeleted & { status: string }
  "invoice.restored": Parents & { status: string }
  "invoice.public_link.rotated": Parents & LinkRotated
  "invoice.public_link.revoked": Parents
  "invoice.overdue": { clientId: string | null; daysOverdue: number }
  "invoice.reminder_sent": { offsetDays: number; phase: "before" | "after" }
  // `percentage` is the decimal text of `settings.late_fee_percentage`, not a number: metadata
  // holds integers only, and a rate such as 1.5 is not one.
  "invoice.late_fee.applied": {
    clientId: string | null
    feeCents: number
    currency: string
    daysLate: number
    policy:
      | { kind: "percentage"; percentage: string; graceDays: number }
      | { kind: "fixed"; amountCents: number; currency: string; graceDays: number }
  }
  "invoice.late_fee.adjusted": Parents & {
    previousCents: number
    feeCents: number
    currency: string
  }
  "invoice.pdf_rendered": PdfRendered
  "invoice.pdf_render_failed": Failure
  "invoice.email_sent": DocumentEmailSent

  "credit_note.created": Parents & {
    invoiceId: string
    currency: string
    totalCents: number
    lineItemCount: number
  }
  "credit_note.deleted": {
    invoiceId: string
    number: string
    totalCents: number
    currency: string
  } & SoftDeleted
  "credit_note.restored": { invoiceId: string; number: string }
  "credit_note.pdf_rendered": PdfRendered
  "credit_note.pdf_render_failed": Failure

  "payment.recorded": PaymentWrite | (PaymentWrite & { source: "markInvoicePaid" })
  "payment.updated": PaymentWrite
  "payment.deleted": PaymentAmounts & SoftDeleted
  "payment.restored": PaymentAmounts
  "payment.stripe.checkout_started": {
    checkoutSessionId: string
    amountCents: number
    currency: string
  }
  "payment.stripe.recorded": PaymentAmounts & { paymentIntentId: string; settled: boolean }
  "payment.stripe.rejected": {
    reason: string
    paymentIntentId: string
    amountCents: number | null
    stripeAmount: number
    currency: string
  }
  "payment.stripe.signature_rejected": { route: string }

  "recurring_invoice.created": RecurringSchedule
  "recurring_invoice.updated": RecurringSchedule
  "recurring_invoice.paused": { clientId: string } & StatusChange
  "recurring_invoice.resumed": { clientId: string } & StatusChange
  "recurring_invoice.cancelled": { clientId: string } & StatusChange
  "recurring_invoice.deleted": { clientId: string } & SoftDeleted
  "recurring_invoice.restored": { clientId: string }
  "recurring_invoice.generated": {
    invoiceId: string
    invoiceNumber: string
    totalCents: number
    currency: string
    occurrence: number
  }

  "template.created": { type: string }
  "template.updated": ChangedFields
  "template.default_changed": { type: string }
  "template.deleted": SoftDeleted
  "template.restored": Record<string, never>

  "data_export.requested": { exportId: string; scope: string; clientId: string | null }
  "data_export.completed": {
    exportId: string
    scope: string
    clientId: string | null
    sizeBytes: number
    entryCount: number
  }
  "data_export.failed": { exportId: string; scope: string } & Failure
  "data_export.downloaded": { exportId: string }
  "data_export.expired": ArtifactsExpired

  "report.exported": {
    report: string
    rowCount: number
    exportedAt: string
    filters: ReportFilters
  }
  "report.pdf_export.requested": { report: string; filters: ReportFilters }
  "report.pdf_export.completed": { report: string; rowCount: number }
  "report.pdf_export.failed": { report: string } & Failure
  // `buildReportExportFilename` builds it from the report's slug and a date, never from anything
  // a person typed.
  "report.pdf_export.downloaded": { filename: string }
  "report.pdf_export.expired": ArtifactsExpired

  "settings.backup.updated": SettingsSecrets
  // `changedFields` names the amounts of the settings whose stored number changed, and
  // `clientRateCount` counts the rates of the clients that follow the default currency. A client
  // whose own stored number changed has a `client.updated` entry as well.
  "settings.defaultCurrency.changed": StatusChange & ChangedFields & { clientRateCount: number }
  "settings.email.updated": SettingsSecrets & { provider: string | null }
  "settings.invoicing.updated": ChangedFields
  "settings.payment.updated": SettingsSecrets
  "settings.mcp.updated": { enabled: boolean }
  "settings.retention.updated": RetentionPolicy
  "settings.taxRates.created": ChangedFields
  "settings.taxRates.updated": ChangedFields
  "settings.taxRates.defaultChanged": ChangedFields
  "settings.taxRates.deleted": ChangedFields
  "settings.taxRates.restored": ChangedFields

  "webhook.endpoint.created": { host: string; events: readonly string[] }
  "webhook.endpoint.enabled": { host: string }
  "webhook.endpoint.disabled": { host: string }
  "webhook.endpoint.secret_rotated": { host: string }
  "webhook.endpoint.deleted": { host: string }
  "webhook.endpoint.auto_disabled": { consecutiveFailures: number }

  "retention.purge.completed": RetentionPolicy & { deletedCounts: Counts; storageObjects: number }

  "instance.backup.completed": {
    destination: string
    archive: string
    archiveAppVersion: string
    schemaMigrationId: string | null
  }
  "instance.backup.failed": { destination: string } & Failure
  "instance.restore.started": Replayable<
    RestoreOperation & {
      schemaComparison: string
      archiveAppVersion: string
      schemaMigrationId: string | null
    }
  >
  "instance.restore.snapshot_taken": Replayable<RestoreOperation & { snapshotPath: string | null }>
  // The checkpoints are named by their head seal's number and chain hash: the one the archive
  // carried (null for an archive that carried none) and the newest the anchor log held before the
  // restore (null when it held none). `epoch` and `sealNo` are the epoch the restored database was
  // sealed into and its first seal.
  "instance.restore.completed": Replayable<
    RestoreOperation & {
      archiveAppVersion: string
      snapshotPath: string | null
      restoredCheckpoint: RestoreCheckpoint | null
      supersededCheckpoint: RestoreCheckpoint | null
      epoch: number
      sealNo: string
    }
  >
  // `--accept-unverified-audit` let a restore go on whose restored audit chain did not verify
  // against the archive's checkpoint: the codes verification found.
  "instance.restore.audit_unverified": RestoreOperation & { findingCodes: readonly string[] }
  "instance.restore.aborted": Replayable<
    RestoreOperation & Failure & { snapshotPath: string | null }
  >
  "instance.reset_data.completed": {
    deletedCounts: Counts
    storageObjects: number
    numberingRewound: Counts
    keptTables: readonly string[]
  }
  "instance.seed_demo.completed": {
    seededCounts: Counts
    numbering: { before: Counts; after: Counts }
  }
  "instance.key_rotation.started": KeyRotationOperation & {
    backupPath: string | null
    encryptedTables: readonly string[]
    encryptedColumns: readonly string[]
  }
  "instance.key_rotation.table_completed": KeyRotationOperation & {
    table: string
    columns: readonly string[]
    rowsScanned: number
    encryptedValuesRotated: number
  }
  "instance.key_rotation.backup_reencrypted": KeyRotationOperation & {
    archive: string
    destination: string
    size: number
  }
  "instance.key_rotation.completed": KeyRotationOperation & {
    backupPath: string | null
    archiveFailures: number
    archivesReencrypted: number
    tables: readonly { table: string; rowsScanned: number; encryptedValuesRotated: number }[]
  }
  "instance.key_rotation.aborted": KeyRotationOperation & Failure

  // Written once, by migration `0015_reshape_audit_logs.sql` and never by a writer here: the rows
  // it copied and the metadata keys it removed from them.
  "audit.log.reshaped": { copiedRows: number; removedKeys: readonly string[] }
  // One `remit:audit verify` run: its outcome, or `failed` when an error stopped it, how much it
  // checked, the codes of what it found (`features/auditChain/services/verify.ts`) and the
  // checkpoint it took after a verified run.
  "audit.verify.completed": {
    outcome: string
    since: boolean
    sealsChecked: number
    rowsChecked: number
    findingCodes: readonly string[]
    checkpointNo: string | null
  }
  // `remit:audit rotate-key`: the key ids of the new and the old signing key, and the checkpoint
  // the old key signed to endorse the new one.
  "audit.signing_key.rotated": { keyId: string; previousKeyId: string; checkpointNo: string }
  // `remit:audit rotate-key --lost`: the key id of the key no earlier key endorsed.
  "audit.signing_key.reset": { keyId: string }
  // `remit:audit adopt`: the epoch it started and that epoch's first seal, which holds this entry.
  "audit.chain.adopted": { epoch: number; sealNo: string }
  // `remit:restore`: the epoch it sealed the restored database into and that epoch's first seal,
  // which holds this entry.
  "audit.chain.restored": { operationId: string; epoch: number; sealNo: string }
}>

export type AuditEventName = keyof AuditEventMap
