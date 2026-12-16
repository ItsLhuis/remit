import { sql } from "drizzle-orm"
import { bigint, check, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core"

// The public half of every key that has signed a checkpoint. The private key never reaches the
// database: it lives in the file `REMIT_AUDIT_SIGNING_KEY_FILE` names
// (`lib/auditChain/signingKey.ts`), so verifying a checkpoint needs only this table. `key_id` is the
// SHA-256 of the raw public key, which the check recomputes. Insert-only: the UPDATE, DELETE and
// TRUNCATE guards are the hand-written `0023_guard_evidence_checkpoints.sql`.
export const auditSigningKeys = pgTable(
  "audit_signing_keys",
  {
    keyId: text("key_id").primaryKey(),
    publicKey: text("public_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow()
  },
  (table) => [
    check("chk_audit_signing_keys_public_key", sql`${table.publicKey} ~ '^[A-Za-z0-9+/]{43}=$'`),
    check(
      "chk_audit_signing_keys_key_id",
      sql`${table.keyId} = encode(sha256(decode(${table.publicKey}, 'base64')), 'hex')`
    )
  ]
)

// One signed checkpoint per row: the head of each evidence stream, as the canonical body in
// `features/auditChain/services/checkpoint.ts` signs it, with the signature over that body. Only the
// `audit` stream exists, so its head is the `audit_*` columns. `audit_row_count` counts every row
// sealed up to and including `audit_seal_no`. `created_at` is the body's `created_at` to the
// microsecond. `key_id` names a row of `audit_signing_keys` without a foreign key, as the seal tables
// name their rows, so a missing key stays something verification reports. `endorses_key_id` is set
// only on the checkpoint a key rotation takes, naming the key the signer endorses, and is part of
// the signed body. Insert-only, by the same hand-written migration.
export const evidenceCheckpoints = pgTable(
  "evidence_checkpoints",
  {
    checkpointNo: bigint("checkpoint_no", { mode: "number" }).primaryKey(),
    format: text("format").notNull(),
    instance: text("instance").notNull(),
    auditEpoch: integer("audit_epoch").notNull(),
    auditSealNo: bigint("audit_seal_no", { mode: "number" }).notNull(),
    auditLastSeq: bigint("audit_last_seq", { mode: "number" }),
    auditChainHash: text("audit_chain_hash").notNull(),
    auditRowCount: bigint("audit_row_count", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    keyId: text("key_id").notNull(),
    endorsesKeyId: text("endorses_key_id"),
    signature: text("signature").notNull()
  },
  (table) => [
    check("chk_evidence_checkpoints_checkpoint_no", sql`${table.checkpointNo} >= 0`),
    check(
      "chk_evidence_checkpoints_audit_head",
      sql`${table.auditEpoch} >= 0 AND ${table.auditSealNo} >= 0 AND ${table.auditRowCount} >= 0`
    ),
    check(
      "chk_evidence_checkpoints_hashes",
      sql`${table.instance} ~ '^[0-9a-f]{64}$' AND ${table.auditChainHash} ~ '^[0-9a-f]{64}$' AND ${table.keyId} ~ '^[0-9a-f]{64}$'`
    ),
    check(
      "chk_evidence_checkpoints_endorses_key_id",
      sql`${table.endorsesKeyId} ~ '^[0-9a-f]{64}$' AND ${table.endorsesKeyId} <> ${table.keyId}`
    ),
    check("chk_evidence_checkpoints_signature", sql`${table.signature} ~ '^[A-Za-z0-9+/]{86}==$'`)
  ]
)
