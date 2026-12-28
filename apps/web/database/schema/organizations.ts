import { sql } from "drizzle-orm"
import { index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core"

import { users } from "./auth"

export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    logo: text("logo"),
    metadata: text("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex("organization_slug_idx").on(table.slug),
    // One business organization per instance, made structural: a unique index on a constant
    // expression holds the table to a single row, so a second organization cannot be stored even by
    // a path that forgot to check. See openspec/specs/instance-ownership/spec.md.
    uniqueIndex("uq_single_organization").on(sql`(true)`)
  ]
)

export const members = pgTable(
  "members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    // Plain `text`, not the `memberRole` enum, even though Remit constrains the values to
    // owner/accountant/assistant: the installed Better Auth version is the schema contract for its
    // own tables (see auth.ts), and it writes this column through its organization APIs. Narrowing
    // it to a pgEnum here would make a role Better Auth considers valid fail the insert.
    role: text("role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow()
  },
  (table) => [
    index("member_user_id_idx").on(table.userId),
    index("member_organization_id_idx").on(table.organizationId),
    uniqueIndex("member_user_organization_idx").on(table.userId, table.organizationId),
    // "Exactly one owner per instance" made structural rather than left to the application: a
    // second owner cannot be inserted even by a path that forgot to check.
    uniqueIndex("uq_member_owner_per_org")
      .on(table.organizationId)
      .where(sql`${table.role} = 'owner'`)
  ]
)

export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    inviterId: uuid("inviter_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow()
  },
  (table) => [
    index("invitation_email_idx").on(table.email),
    index("invitation_organization_id_idx").on(table.organizationId),
    index("invitation_status_idx").on(table.status)
  ]
)
