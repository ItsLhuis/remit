-- `evidence_checkpoints` holds the signed heads of the evidence streams and `audit_signing_keys` the
-- public keys that verify them. Both are evidence the way the audit log is: no UPDATE, no DELETE, no
-- TRUNCATE, by anyone. A checkpoint that could be rewritten would let whoever rewrote the chain
-- rewrite what it was anchored to, and a key that could be replaced would let them re-sign it.
--
-- Written by hand because Drizzle has no way to declare a trigger. It reuses `insert_only_guard()`
-- from `0001_insert_only_guards.sql` and names only the two tables, so the squash before the schema
-- freeze appends it unchanged after the generated baseline.
CREATE TRIGGER audit_signing_keys_no_update
BEFORE UPDATE ON "audit_signing_keys"
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_signing_keys_no_delete
BEFORE DELETE ON "audit_signing_keys"
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_signing_keys_no_truncate
BEFORE TRUNCATE ON "audit_signing_keys"
FOR EACH STATEMENT EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER evidence_checkpoints_no_update
BEFORE UPDATE ON "evidence_checkpoints"
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER evidence_checkpoints_no_delete
BEFORE DELETE ON "evidence_checkpoints"
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER evidence_checkpoints_no_truncate
BEFORE TRUNCATE ON "evidence_checkpoints"
FOR EACH STATEMENT EXECUTE FUNCTION insert_only_guard();
