import type postgres from "postgres"

import { type AuditRow } from "./row"

// The insert for a writer that holds only a postgres.js client or connection and no Drizzle
// database: `scripts/core/keyRotation/audit.ts`, and the signing key changes in
// `features/auditChain/checkpointWrites.ts`, which write on the reserved connection that holds the
// anchor log's lock, inside the transaction it opened by hand. It inserts the row `buildAuditRow`
// built, so the entry carries the same principal and passed the same metadata check as one
// `writeAuditEntry` writes. The column list is fixed and every value is a bound parameter. The
// metadata goes in as JSON text cast to jsonb, never through `client.json`: Drizzle's postgres-js
// driver turns the client's json serializers into pass-throughs, so a client it shares would send
// the object unserialized, and a client it does not share would encode pre-stringified text a
// second time. Imports nothing that opens a connection, like `row.ts`.
export async function insertAuditRowWithPostgres(
  client: postgres.ISql,
  row: AuditRow
): Promise<void> {
  const metadata = row.metadata === null ? null : JSON.stringify(row.metadata)

  await client`
    INSERT INTO audit_logs (
      event,
      actor_type,
      actor_id,
      on_behalf_of_type,
      on_behalf_of_id,
      session_id,
      auth_method,
      actor_roles,
      target_entity_type,
      target_entity_id,
      metadata,
      ip_address,
      user_agent
    ) VALUES (
      ${row.event},
      ${row.actorType},
      ${row.actorId},
      ${row.onBehalfOfType},
      ${row.onBehalfOfId},
      ${row.sessionId},
      ${row.authMethod},
      ${row.actorRoles},
      ${row.targetEntityType},
      ${row.targetEntityId},
      ${metadata}::jsonb,
      ${row.ipAddress},
      ${row.userAgent}
    )
  `
}
