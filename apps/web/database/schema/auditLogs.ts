import { sql } from "drizzle-orm"
import {
  bigint,
  check,
  customType,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid
} from "drizzle-orm/pg-core"

// Every principal type the audit trail will ever name, including `contact`, `service`, `scim` and
// `operator`, which no writer records yet: the rows are to be hash-chained, and adding an enum value
// to a chained table later is the reshaping this list exists to avoid.
export const auditActorType = pgEnum("audit_actor_type", [
  "user",
  "api_token",
  "system",
  "public_link",
  "anonymous",
  "host_cli",
  "contact",
  "service",
  "scim",
  "operator"
])

// Drizzle has no `xid8` builder. postgres.js has no parser for its OID either and returns the
// decimal text, which is the form a transaction id keeps: it can exceed a safe integer.
const transactionId = customType<{ data: string; driverData: string }>({
  dataType() {
    return "xid8"
  }
})

// Insert-only, and every id is an id with no foreign key and no referential action, so a row
// outlives everything it names. The UPDATE, DELETE and TRUNCATE guards
// (`0001_insert_only_guards.sql`) and the trigger that stamps `tx_id` and `created_at` on every
// insert over whatever a writer passed (`0018_stamp_audit_log_inserts.sql`) are hand-written
// migrations; the defaults below only keep both optional to a writer.
export const auditLogs = pgTable(
  "audit_logs",
  {
    seq: bigint("seq", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    txId: transactionId("tx_id")
      .notNull()
      .default(sql`pg_current_xact_id()`),
    event: text("event").notNull(),
    actorType: auditActorType("actor_type").notNull(),
    actorId: text("actor_id"),
    onBehalfOfType: auditActorType("on_behalf_of_type"),
    onBehalfOfId: text("on_behalf_of_id"),
    sessionId: text("session_id"),
    authMethod: text("auth_method"),
    actorRoles: text("actor_roles").array(),
    entityId: uuid("entity_id"),
    correlationId: text("correlation_id"),
    targetEntityType: text("target_entity_type"),
    targetEntityId: text("target_entity_id"),
    metadata: jsonb("metadata"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow()
  },
  (table) => [
    index("audit_logs_event_created_at_idx").on(table.event, table.createdAt.desc()),
    index("audit_logs_actor_idx").on(table.actorType, table.actorId),
    index("audit_logs_target_idx").on(table.targetEntityType, table.targetEntityId),
    index("audit_logs_tx_id_idx").on(table.txId),
    check(
      "chk_audit_logs_actor_id_unless_anonymous",
      sql`(${table.actorType} = 'anonymous') = (${table.actorId} IS NULL)`
    ),
    check(
      "chk_audit_logs_on_behalf_of_pair",
      sql`(${table.onBehalfOfType} IS NULL) = (${table.onBehalfOfId} IS NULL)`
    )
  ]
)
