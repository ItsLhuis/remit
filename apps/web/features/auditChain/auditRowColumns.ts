import { sql } from "drizzle-orm"

import { type AuditRowInput } from "./services"

// One `audit_logs` row, aliased `a`, as the encoding reads it (`services/encoding.ts`): every
// integer and the time as decimal text, the time in microseconds, and `metadata` as the jsonb
// text, never a parsed value. The sealer (`systemWrites.ts`) and verification (`queries.ts`) both
// select through it, so a row verifies only against the exact form it was sealed from.
export const AUDIT_ROW_COLUMNS = sql`
  a.seq::text AS seq, a.tx_id::text AS tx_id,
  (extract(epoch FROM a.created_at) * 1000000)::bigint::text AS created_at_micros,
  a.event, a.actor_type::text AS actor_type, a.actor_id,
  a.on_behalf_of_type::text AS on_behalf_of_type, a.on_behalf_of_id, a.session_id,
  a.auth_method, a.actor_roles, a.entity_id::text AS entity_id, a.correlation_id,
  a.target_entity_type, a.target_entity_id, a.metadata::text AS metadata_json, a.ip_address,
  a.user_agent
`

export type AuditRowRecord = {
  seq: string
  tx_id: string
  created_at_micros: string
  event: string
  actor_type: string
  actor_id: string | null
  on_behalf_of_type: string | null
  on_behalf_of_id: string | null
  session_id: string | null
  auth_method: string | null
  actor_roles: string[] | null
  entity_id: string | null
  correlation_id: string | null
  target_entity_type: string | null
  target_entity_id: string | null
  metadata_json: string | null
  ip_address: string | null
  user_agent: string | null
}

export function toAuditRowInput(row: AuditRowRecord): AuditRowInput {
  return {
    seq: row.seq,
    txId: row.tx_id,
    createdAtMicros: row.created_at_micros,
    event: row.event,
    actorType: row.actor_type,
    actorId: row.actor_id,
    onBehalfOfType: row.on_behalf_of_type,
    onBehalfOfId: row.on_behalf_of_id,
    sessionId: row.session_id,
    authMethod: row.auth_method,
    actorRoles: row.actor_roles,
    entityId: row.entity_id,
    correlationId: row.correlation_id,
    targetEntityType: row.target_entity_type,
    targetEntityId: row.target_entity_id,
    metadataJson: row.metadata_json,
    ipAddress: row.ip_address,
    userAgent: row.user_agent
  }
}
