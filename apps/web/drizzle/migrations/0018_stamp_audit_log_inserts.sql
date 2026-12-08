-- Stamps `tx_id` and `created_at` on every insert into `audit_logs`, over whatever the writer passed.
-- A writer cannot choose either value: the sealer trusts `tx_id` to say which transaction wrote a
-- row, and `created_at` to say when. The column defaults alone would let a writer pass its own.
--
-- Written by hand because Drizzle has no way to declare a trigger. It reads only the two columns the
-- schema declares, so the squash before the schema freeze appends it unchanged after the generated
-- baseline, as it does `0001_insert_only_guards.sql`. It runs after the copy in
-- `0015_reshape_audit_logs.sql`, so the copied rows kept their `created_at`.
CREATE OR REPLACE FUNCTION audit_logs_stamp_insert()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tx_id := pg_current_xact_id();
  NEW.created_at := now();

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_stamp_insert
BEFORE INSERT ON "audit_logs"
FOR EACH ROW EXECUTE FUNCTION audit_logs_stamp_insert();
