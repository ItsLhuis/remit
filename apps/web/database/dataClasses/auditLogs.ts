import { type auditLogs } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

// `target_entity_type` is a text column, not an enum, so nothing proves this list complete: it names
// every value a writer passes, through `writeAudit` in lib/audit/index.ts, `buildAuditRow` in
// lib/audit/row.ts, the direct inserts of features/trash/purge.ts,
// features/dataExport/systemWrites.ts, scripts/reset-password.ts and
// scripts/core/audit/operationalAudit.ts, and the raw SQL of scripts/core/keyRotation/audit.ts. A
// writer that passes a new value adds it here. A `team_member` target carries the member's user id;
// `instance`, `report` and `team_invitation` name no row, the last carrying the digest of an
// invitation id (`toInvitationAuditId` in features/team/services/invitationAuditId.ts).
const targetSubject = {
  polymorphic: {
    typeColumn: "targetEntityType",
    idColumn: "targetEntityId",
    targets: {
      user: "users",
      team_member: "users",
      client: "clients",
      client_contact: "client_contacts",
      lead: "leads",
      project: "projects",
      task: "tasks",
      time_entry: "time_entries",
      proposal: "proposals",
      contract: "contracts",
      invoice: "invoices",
      credit_note: "credit_notes",
      payment: "payments",
      expense: "expenses",
      recurring_invoice: "recurring_invoices",
      attachment: "attachments",
      activity_log: "activity_logs",
      data_export: "data_exports",
      report_export: "report_exports",
      template: "templates",
      tax_rate: "tax_rates",
      settings: "settings",
      api_token: "api_tokens",
      webhook_endpoint: "webhook_endpoints",
      instance: null,
      report: null,
      team_invitation: null
    }
  }
} as const

export const auditLogsDataClasses = {
  audit_logs: {
    class: "audit",
    subject: { kind: "principal", path: ["actorUserId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      seq: { sensitivity: "normal", freeText: false },
      txId: { sensitivity: "normal", freeText: false },
      event: { sensitivity: "normal", freeText: false },
      actorType: { sensitivity: "normal", freeText: false },
      actorId: { sensitivity: "normal", freeText: false },
      onBehalfOfType: { sensitivity: "normal", freeText: false },
      onBehalfOfId: { sensitivity: "normal", freeText: false },
      sessionId: { sensitivity: "normal", freeText: false },
      authMethod: { sensitivity: "normal", freeText: false },
      actorRoles: { sensitivity: "normal", freeText: false },
      actorUserId: { sensitivity: "normal", freeText: false },
      actorRole: { sensitivity: "normal", freeText: false },
      entityId: { sensitivity: "normal", freeText: false },
      correlationId: { sensitivity: "normal", freeText: false },
      targetEntityType: { subject: targetSubject, sensitivity: "normal", freeText: false },
      targetEntityId: { subject: targetSubject, sensitivity: "normal", freeText: false },
      // Free text: some events record emails, names, file names and typed text, not only ids.
      metadata: { subject: { kind: "indirect" }, sensitivity: "personal", freeText: true },
      ipAddress: { sensitivity: "personal", freeText: false },
      userAgent: { sensitivity: "personal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof auditLogs>>
}
