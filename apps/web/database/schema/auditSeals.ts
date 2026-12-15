import { sql } from "drizzle-orm"
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp
} from "drizzle-orm/pg-core"

import { transactionId } from "./transactionId"

// The hash chain over `audit_logs`, written only by the sealer
// (`features/auditChain/systemWrites.ts`). Both tables are insert-only: the UPDATE, DELETE and
// TRUNCATE guards are the hand-written `0020_guard_audit_seals.sql`. Every reference is an id with
// no foreign key, as on `audit_logs`, so a deleted seal or a deleted row stays something
// verification can report rather than something the database refuses or cascades. Hashes are
// lower-case hex, the form an instance export carries.
//
// `watermark` and the two `watermark_candidate_*` columns are the sealer's bookkeeping, not
// evidence, and `chain_hash` does not cover them (`audit-trail` spec, D4; `chain.ts`). Nor does it
// cover `caught_up`, which marks the last seal of a pass that sealed every row below its horizon:
// verification reads it only to bound which rows a later seal may hold. The sealer sets it on
// every seal; the default is the reading that claims nothing.
export const auditSeals = pgTable(
  "audit_seals",
  {
    sealNo: bigint("seal_no", { mode: "number" }).primaryKey(),
    epoch: integer("epoch").notNull(),
    horizon: transactionId("horizon").notNull(),
    firstSeq: bigint("first_seq", { mode: "number" }),
    lastSeq: bigint("last_seq", { mode: "number" }),
    rowCount: integer("row_count").notNull(),
    rowsDigest: text("rows_digest").notNull(),
    chainHash: text("chain_hash").notNull(),
    genesisNonce: text("genesis_nonce"),
    sealedAt: timestamp("sealed_at", { withTimezone: true, mode: "date" }).notNull(),
    watermark: bigint("watermark", { mode: "number" }).notNull(),
    watermarkCandidateSeq: bigint("watermark_candidate_seq", { mode: "number" }).notNull(),
    watermarkCandidateXid: transactionId("watermark_candidate_xid").notNull(),
    caughtUp: boolean("caught_up").notNull().default(false)
  },
  (table) => [
    check("chk_audit_seals_seal_no", sql`${table.sealNo} >= 0`),
    check("chk_audit_seals_epoch", sql`${table.epoch} >= 0`),
    check("chk_audit_seals_row_count", sql`${table.rowCount} >= 0`),
    check(
      "chk_audit_seals_row_range",
      sql`(${table.firstSeq} IS NULL) = (${table.rowCount} = 0) AND (${table.firstSeq} IS NULL) = (${table.lastSeq} IS NULL) AND ${table.firstSeq} <= ${table.lastSeq}`
    ),
    check(
      "chk_audit_seals_hashes",
      sql`${table.rowsDigest} ~ '^[0-9a-f]{64}$' AND ${table.chainHash} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "chk_audit_seals_genesis_nonce",
      sql`(${table.sealNo} = 0) = (${table.genesisNonce} IS NOT NULL) AND ${table.genesisNonce} ~ '^[0-9a-f]{64}$'`
    ),
    check("chk_audit_seals_watermark", sql`${table.watermark} >= 0`)
  ]
)

// One record per sealed `audit_logs` row. `seq` is the primary key, so a row can never be sealed
// twice, whatever the sealer's advisory lock does.
export const auditSealedRows = pgTable(
  "audit_sealed_rows",
  {
    seq: bigint("seq", { mode: "number" }).primaryKey(),
    sealNo: bigint("seal_no", { mode: "number" }).notNull(),
    encodingVersion: smallint("encoding_version").notNull(),
    rowHash: text("row_hash").notNull()
  },
  (table) => [
    index("audit_sealed_rows_seal_no_idx").on(table.sealNo),
    check("chk_audit_sealed_rows_row_hash", sql`${table.rowHash} ~ '^[0-9a-f]{64}$'`)
  ]
)
