CREATE TABLE "audit_sealed_rows" (
	"seq" bigint PRIMARY KEY NOT NULL,
	"seal_no" bigint NOT NULL,
	"encoding_version" smallint NOT NULL,
	"row_hash" text NOT NULL,
	CONSTRAINT "chk_audit_sealed_rows_row_hash" CHECK ("audit_sealed_rows"."row_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "audit_seals" (
	"seal_no" bigint PRIMARY KEY NOT NULL,
	"epoch" integer NOT NULL,
	"horizon" "xid8" NOT NULL,
	"first_seq" bigint,
	"last_seq" bigint,
	"row_count" integer NOT NULL,
	"rows_digest" text NOT NULL,
	"chain_hash" text NOT NULL,
	"genesis_nonce" text,
	"sealed_at" timestamp with time zone NOT NULL,
	"watermark" bigint NOT NULL,
	"watermark_candidate_seq" bigint NOT NULL,
	"watermark_candidate_xid" "xid8" NOT NULL,
	CONSTRAINT "chk_audit_seals_seal_no" CHECK ("audit_seals"."seal_no" >= 0),
	CONSTRAINT "chk_audit_seals_epoch" CHECK ("audit_seals"."epoch" >= 0),
	CONSTRAINT "chk_audit_seals_row_count" CHECK ("audit_seals"."row_count" >= 0),
	CONSTRAINT "chk_audit_seals_row_range" CHECK (("audit_seals"."first_seq" IS NULL) = ("audit_seals"."row_count" = 0) AND ("audit_seals"."first_seq" IS NULL) = ("audit_seals"."last_seq" IS NULL) AND "audit_seals"."first_seq" <= "audit_seals"."last_seq"),
	CONSTRAINT "chk_audit_seals_hashes" CHECK ("audit_seals"."rows_digest" ~ '^[0-9a-f]{64}$' AND "audit_seals"."chain_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "chk_audit_seals_genesis_nonce" CHECK (("audit_seals"."seal_no" = 0) = ("audit_seals"."genesis_nonce" IS NOT NULL) AND "audit_seals"."genesis_nonce" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "chk_audit_seals_watermark" CHECK ("audit_seals"."watermark" >= 0)
);
--> statement-breakpoint
CREATE INDEX "audit_sealed_rows_seal_no_idx" ON "audit_sealed_rows" USING btree ("seal_no");