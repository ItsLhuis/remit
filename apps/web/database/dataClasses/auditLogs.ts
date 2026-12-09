import { type auditLogs } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

// `target_entity_type` is a text column, not an enum, so nothing proves this list complete: it
// names every value a writer passes to `buildAuditRow` in lib/audit/row.ts, which builds every
// row. A writer that passes a new value adds it here. A `team_member` target carries the member's
// user id; `instance`, `report` and `team_invitation` name no row, the last carrying the digest of
// an invitation id (`toInvitationAuditId` in features/team/services/invitationAuditId.ts).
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

// Only a `user` or an `api_token` principal is a row. A job, an integration, a host command and the
// migration that reshaped the table are named, not stored; a `public_link` holder is an invoice,
// proposal, contract or client, which one the type does not say; and the types no writer records
// yet name nothing until their writers exist.
const principalTargets = {
  user: "users",
  api_token: "api_tokens",
  system: null,
  public_link: null,
  anonymous: null,
  host_cli: null,
  contact: null,
  service: null,
  scim: null,
  operator: null
} as const

const actorSubject = {
  polymorphic: { typeColumn: "actorType", idColumn: "actorId", targets: principalTargets }
} as const

const onBehalfOfSubject = {
  polymorphic: { typeColumn: "onBehalfOfType", idColumn: "onBehalfOfId", targets: principalTargets }
} as const

export const auditLogsDataClasses = {
  audit_logs: {
    class: "audit",
    subject: actorSubject,
    columns: {
      seq: { sensitivity: "normal", freeText: false },
      txId: { sensitivity: "normal", freeText: false },
      event: { sensitivity: "normal", freeText: false },
      actorType: { sensitivity: "normal", freeText: false },
      actorId: { sensitivity: "normal", freeText: false },
      onBehalfOfType: { subject: onBehalfOfSubject, sensitivity: "normal", freeText: false },
      onBehalfOfId: { subject: onBehalfOfSubject, sensitivity: "normal", freeText: false },
      sessionId: { sensitivity: "normal", freeText: false },
      authMethod: { sensitivity: "normal", freeText: false },
      actorRoles: { sensitivity: "normal", freeText: false },
      entityId: { sensitivity: "normal", freeText: false },
      correlationId: { sensitivity: "normal", freeText: false },
      targetEntityType: { subject: targetSubject, sensitivity: "normal", freeText: false },
      targetEntityId: { subject: targetSubject, sensitivity: "normal", freeText: false },
      // Ids, counts, flags, closed values and technical values such as host paths (`AuditEventMap`
      // in lib/audit/events.ts, `data-classification` D11), checked at write; the ids may name
      // anyone.
      metadata: { subject: { kind: "indirect" }, sensitivity: "normal", freeText: false },
      ipAddress: { sensitivity: "personal", freeText: false },
      userAgent: { sensitivity: "personal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof auditLogs>>
}
