import { sql } from "drizzle-orm"

import { afterAll, beforeEach } from "vitest"

import { client, database } from "./database"

// The `DISABLE TRIGGER` statements below are the only sanctioned place in the repository where the
// insert-only guards are switched off. Migrations 0001, 0020 and 0023 put BEFORE UPDATE / DELETE /
// TRUNCATE triggers on `audit_logs`, `contract_signatures`, `audit_seals`, `audit_sealed_rows`,
// `evidence_checkpoints` and `audit_signing_keys` that raise instead of applying the statement, so a
// per-test truncation aborts without them.
// Another insert-only table added to the schema has to be named here too, or every integration test
// starts failing on this reset rather than on anything it asserts.
beforeEach(async () => {
  await database.execute(sql`
    DO $$ DECLARE
      table_names TEXT;
    BEGIN
      SELECT string_agg(format('%I.%I', schemaname, tablename), ', ' ORDER BY tablename)
      INTO table_names
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename <> 'drizzle_migrations';

      IF table_names IS NULL THEN
        RETURN;
      END IF;

      ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_truncate;
      ALTER TABLE audit_seals DISABLE TRIGGER audit_seals_no_truncate;
      ALTER TABLE audit_sealed_rows DISABLE TRIGGER audit_sealed_rows_no_truncate;
      ALTER TABLE evidence_checkpoints DISABLE TRIGGER evidence_checkpoints_no_truncate;
      ALTER TABLE audit_signing_keys DISABLE TRIGGER audit_signing_keys_no_truncate;
      ALTER TABLE contract_signatures DISABLE TRIGGER contract_signatures_no_truncate;

      EXECUTE 'TRUNCATE TABLE ' || table_names || ' RESTART IDENTITY CASCADE';

      ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_truncate;
      ALTER TABLE audit_seals ENABLE TRIGGER audit_seals_no_truncate;
      ALTER TABLE audit_sealed_rows ENABLE TRIGGER audit_sealed_rows_no_truncate;
      ALTER TABLE evidence_checkpoints ENABLE TRIGGER evidence_checkpoints_no_truncate;
      ALTER TABLE audit_signing_keys ENABLE TRIGGER audit_signing_keys_no_truncate;
      ALTER TABLE contract_signatures ENABLE TRIGGER contract_signatures_no_truncate;
    END $$
  `)
})

afterAll(async () => {
  await client.end()
})
