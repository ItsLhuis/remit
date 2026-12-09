-- `audit_seals` and `audit_sealed_rows` are the hash chain over `audit_logs`, and evidence the way
-- the log is: no UPDATE, no DELETE, no TRUNCATE, by anyone. A seal that could be rewritten would let
-- whoever rewrote an audit row rewrite the hash that proves it too.
--
-- Written by hand because Drizzle has no way to declare a trigger. It reuses `insert_only_guard()`
-- from `0001_insert_only_guards.sql` and names only the two tables, so the squash before the schema
-- freeze appends it unchanged after the generated baseline.
CREATE TRIGGER audit_seals_no_update
BEFORE UPDATE ON "audit_seals"
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_seals_no_delete
BEFORE DELETE ON "audit_seals"
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_seals_no_truncate
BEFORE TRUNCATE ON "audit_seals"
FOR EACH STATEMENT EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_sealed_rows_no_update
BEFORE UPDATE ON "audit_sealed_rows"
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_sealed_rows_no_delete
BEFORE DELETE ON "audit_sealed_rows"
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_sealed_rows_no_truncate
BEFORE TRUNCATE ON "audit_sealed_rows"
FOR EACH STATEMENT EXECUTE FUNCTION insert_only_guard();
