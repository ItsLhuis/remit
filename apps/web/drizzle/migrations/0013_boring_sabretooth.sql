CREATE TYPE "public"."audit_actor_type" AS ENUM('user', 'api_token', 'system', 'public_link', 'anonymous', 'host_cli', 'contact', 'service', 'scim', 'operator');--> statement-breakpoint
ALTER TABLE "audit_logs" ALTER COLUMN "target_entity_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "seq" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "audit_logs_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "tx_id" "xid8" DEFAULT pg_current_xact_id();--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "actor_type" "audit_actor_type";--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "actor_id" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "on_behalf_of_type" "audit_actor_type";--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "on_behalf_of_id" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "auth_method" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "actor_roles" text[];--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "entity_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "correlation_id" text;