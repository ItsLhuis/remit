-- Makes every transaction that inserts into `audit_logs` hold its transaction id before it takes a
-- `seq`. Postgres evaluates the identity's `nextval` while it builds each row, before the BEFORE ROW
-- trigger `audit_logs_stamp_insert` (`0018_stamp_audit_log_inserts.sql`) assigns the id, so without
-- this a transaction could hold a `seq` and no id yet. A BEFORE STATEMENT trigger fires before the
-- statement produces its first row, so once it calls `pg_current_xact_id()` every `seq` is taken by
-- a transaction that already has an id. The sealer's watermark depends on it
-- (`features/auditChain/systemWrites.ts`): every `seq` up to the sequence value a pass reads was
-- taken by a transaction whose id is below the id the pass takes afterwards, so once the horizon
-- reaches that id every row up to that `seq` is committed or gone. That also needs the identity's
-- CACHE 1, which `audit_logs_seq_seq` has.
--
-- Written by hand because Drizzle has no way to declare a trigger. It reads no column, so the squash
-- before the schema freeze appends it unchanged after the generated baseline.
CREATE OR REPLACE FUNCTION audit_logs_hold_transaction_id()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_current_xact_id();

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_hold_transaction_id
BEFORE INSERT ON "audit_logs"
FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_hold_transaction_id();
