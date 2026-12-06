import { sql } from "drizzle-orm"
import {
  bigint,
  customType,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid
} from "drizzle-orm/pg-core"

import { users } from "./auth"
import { memberRole } from "./enums"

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

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    txId: transactionId("tx_id").default(sql`pg_current_xact_id()`),
    event: text("event").notNull(),
    actorType: auditActorType("actor_type"),
    actorId: text("actor_id"),
    onBehalfOfType: auditActorType("on_behalf_of_type"),
    onBehalfOfId: text("on_behalf_of_id"),
    sessionId: text("session_id"),
    authMethod: text("auth_method"),
    actorRoles: text("actor_roles").array(),
    // Nullable and `set null` rather than cascading: the table is insert-only (`security.md` — no
    // UPDATE or DELETE ever exists for it, and migration `0001_insert_only_guards.sql` backs that with
    // UPDATE / DELETE / TRUNCATE triggers), so an entry has to outlive the actor it records, and pre-auth
    // events such as a failed login have no actor to point at in the first place.
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    actorRole: memberRole("actor_role"),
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
    index("audit_logs_actor_idx").on(table.actorUserId),
    index("audit_logs_target_idx").on(table.targetEntityType, table.targetEntityId)
  ]
)
