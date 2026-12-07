ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_actor_user_id_users_id_fk";
--> statement-breakpoint
DROP INDEX "audit_logs_actor_idx";--> statement-breakpoint
ALTER TABLE "audit_logs" ALTER COLUMN "tx_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_logs" ALTER COLUMN "actor_type" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "audit_logs_tx_id_idx" ON "audit_logs" USING btree ("tx_id");--> statement-breakpoint
CREATE INDEX "audit_logs_actor_idx" ON "audit_logs" USING btree ("actor_type","actor_id");--> statement-breakpoint
ALTER TABLE "audit_logs" DROP COLUMN "id";--> statement-breakpoint
ALTER TABLE "audit_logs" DROP COLUMN "actor_user_id";--> statement-breakpoint
ALTER TABLE "audit_logs" DROP COLUMN "actor_role";--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "chk_audit_logs_actor_id_unless_anonymous" CHECK (("audit_logs"."actor_type" = 'anonymous') = ("audit_logs"."actor_id" IS NULL));--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "chk_audit_logs_on_behalf_of_pair" CHECK (("audit_logs"."on_behalf_of_type" IS NULL) = ("audit_logs"."on_behalf_of_id" IS NULL));