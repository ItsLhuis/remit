import { sql } from "drizzle-orm"
import {
  bigint,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar
} from "drizzle-orm/pg-core"

import { clients } from "./clients"
import { discountType, proposalStatus } from "./enums"
import { softDelete, timestamps } from "./helpers"
import { templates } from "./templates"
import { uploads } from "./uploads"

// A conversion is recorded only on the produced document, as `invoices.proposal_id`
// (`features/invoices/conversion.ts`) or `contracts.proposal_id`
// (`features/contracts/mutations.ts`); this table has no `converted_to_*` column.
export const proposals = pgTable(
  "proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // No `.references(...)`: the relationship is the composite `fk_proposals_project_client` added
    // in migration `0002_document_parent_agreement.sql`, which points at `(projects.id,
    // projects.client_id)` so the pair below can never name a project and someone else's client.
    // `ON DELETE SET NULL (project_id) ON UPDATE RESTRICT` is not expressible through
    // `foreignKey().onDelete()`, so the TypeScript schema does not state this link on its own.
    projectId: uuid("project_id"),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    templateId: uuid("template_id").references(() => templates.id, { onDelete: "set null" }),
    // The rendered PDF, and the snapshot of what was sent. Written once by the `proposal.pdf.render` job and never
    // regenerated: re-rendering later would silently restyle a document the client already holds if
    // the template were edited afterwards, so the stored object *is* the record. See
    // `database/schema/invoices.ts` for the full reasoning behind this column.
    pdfUploadId: uuid("pdf_upload_id").references(() => uploads.id, { onDelete: "set null" }),
    number: text("number").notNull().unique(),
    status: proposalStatus("status").notNull().default("draft"),
    currency: varchar("currency", { length: 3 }).notNull().default("EUR"),
    discountType: discountType("discount_type"),
    discountPercentage: numeric("discount_percentage", { precision: 9, scale: 6 }),
    discountAmountCents: bigint("discount_amount_cents", { mode: "number" }),
    subtotalCents: bigint("subtotal_cents", { mode: "number" }).notNull().default(0),
    discountAmountTotalCents: bigint("discount_amount_total_cents", { mode: "number" })
      .notNull()
      .default(0),
    taxAmountCents: bigint("tax_amount_cents", { mode: "number" }).notNull().default(0),
    totalCents: bigint("total_cents", { mode: "number" }).notNull().default(0),
    validUntil: date("valid_until", { mode: "date" }),
    notes: text("notes"),
    // Minted at draft creation and never surfaced before `issued_at`; null is the revoked state.
    publicToken: text("public_token"),
    firstViewedAt: timestamp("first_viewed_at", { withTimezone: true, mode: "date" }),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true, mode: "date" }),
    viewCount: integer("view_count").notNull().default(0),
    issuedAt: timestamp("issued_at", { withTimezone: true, mode: "date" }),
    // Set on acceptance by `recordProposalResponse` in `features/proposals/publicResponse.ts` and
    // never written afterwards; a rejected proposal keeps it null.
    lockedAt: timestamp("locked_at", { withTimezone: true, mode: "date" }),
    respondedAt: timestamp("responded_at", { withTimezone: true, mode: "date" }),
    respondedIp: text("responded_ip"),
    // The address the spent code was mailed to, written with the response by
    // `recordProposalResponse` in `features/proposals/publicResponse.ts`. It lives here, not in the
    // audit entry, because an insert-only row could never forget it.
    respondedByEmail: text("responded_by_email"),
    rejectionReason: text("rejection_reason"),
    ...softDelete,
    ...timestamps
  },
  (table) => [
    index("proposals_project_id_idx").on(table.projectId),
    index("proposals_client_id_idx").on(table.clientId),
    index("proposals_template_id_idx").on(table.templateId),
    index("proposals_pdf_upload_id_idx").on(table.pdfUploadId),
    index("proposals_status_idx").on(table.status),
    uniqueIndex("proposals_public_token_idx").on(table.publicToken),
    check(
      "chk_proposals_parent",
      sql`${table.projectId} IS NOT NULL OR ${table.clientId} IS NOT NULL`
    ),
    check(
      "chk_proposals_project_requires_client",
      sql`${table.projectId} IS NULL OR ${table.clientId} IS NOT NULL`
    ),
    check(
      "chk_proposals_discount_percentage",
      sql`${table.discountPercentage} IS NULL OR (${table.discountPercentage} >= 0 AND ${table.discountPercentage} <= 100)`
    ),
    check(
      "chk_proposals_discount_amount",
      sql`${table.discountAmountCents} IS NULL OR ${table.discountAmountCents} >= 0`
    ),
    check(
      "chk_proposals_discount_shape",
      sql`(${table.discountType} IS NULL AND ${table.discountPercentage} IS NULL AND ${table.discountAmountCents} IS NULL) OR (${table.discountType} = 'percentage' AND ${table.discountPercentage} IS NOT NULL AND ${table.discountAmountCents} IS NULL) OR (${table.discountType} = 'fixed' AND ${table.discountAmountCents} IS NOT NULL AND ${table.discountPercentage} IS NULL)`
    ),
    check(
      "chk_proposals_totals",
      sql`${table.subtotalCents} >= 0 AND ${table.discountAmountTotalCents} >= 0 AND ${table.taxAmountCents} >= 0 AND ${table.totalCents} >= 0`
    ),
    check("chk_proposals_view_count", sql`${table.viewCount} >= 0`),
    check(
      "chk_proposals_response",
      sql`(${table.status} NOT IN ('accepted', 'rejected')) OR (${table.respondedAt} IS NOT NULL AND ${table.respondedIp} IS NOT NULL)`
    )
  ]
)
