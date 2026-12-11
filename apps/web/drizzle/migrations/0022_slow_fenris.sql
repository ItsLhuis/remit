CREATE TABLE "audit_signing_keys" (
	"key_id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_audit_signing_keys_public_key" CHECK ("audit_signing_keys"."public_key" ~ '^[A-Za-z0-9+/]{43}=$'),
	CONSTRAINT "chk_audit_signing_keys_key_id" CHECK ("audit_signing_keys"."key_id" = encode(sha256(decode("audit_signing_keys"."public_key", 'base64')), 'hex'))
);
--> statement-breakpoint
CREATE TABLE "evidence_checkpoints" (
	"checkpoint_no" bigint PRIMARY KEY NOT NULL,
	"format" text NOT NULL,
	"instance" text NOT NULL,
	"audit_epoch" integer NOT NULL,
	"audit_seal_no" bigint NOT NULL,
	"audit_last_seq" bigint,
	"audit_chain_hash" text NOT NULL,
	"audit_row_count" bigint NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"key_id" text NOT NULL,
	"signature" text NOT NULL,
	CONSTRAINT "chk_evidence_checkpoints_checkpoint_no" CHECK ("evidence_checkpoints"."checkpoint_no" >= 0),
	CONSTRAINT "chk_evidence_checkpoints_audit_head" CHECK ("evidence_checkpoints"."audit_epoch" >= 0 AND "evidence_checkpoints"."audit_seal_no" >= 0 AND "evidence_checkpoints"."audit_row_count" >= 0),
	CONSTRAINT "chk_evidence_checkpoints_hashes" CHECK ("evidence_checkpoints"."instance" ~ '^[0-9a-f]{64}$' AND "evidence_checkpoints"."audit_chain_hash" ~ '^[0-9a-f]{64}$' AND "evidence_checkpoints"."key_id" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "chk_evidence_checkpoints_signature" CHECK ("evidence_checkpoints"."signature" ~ '^[A-Za-z0-9+/]{86}==$')
);
