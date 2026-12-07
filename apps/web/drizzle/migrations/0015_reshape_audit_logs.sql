-- Rebuilds `audit_logs` into its principal shape by copy and swap, in this migration's transaction.
--
-- Written by hand because Drizzle cannot express any of it: a data copy, the triggers, and a rename
-- of a table, its indexes, its primary key and its identity sequence. Drizzle-kit keeps the previous
-- snapshot for a custom migration, so this file must leave the table exactly as that snapshot
-- describes it, under the same names (the old columns, the `actor_user_id` foreign key included):
-- the generated migration after it diffs from that snapshot and drops what this one still carries.
-- `lib/audit/__tests__/contractMigration.integration.test.ts` replays this file over legacy rows and
-- compares the catalog with the snapshot.
--
-- The table is insert-only (`0001_insert_only_guards.sql`), so no row is ever updated in place, and
-- no guard is lifted: `DISABLE TRIGGER` and `session_replication_role` are not used. DDL fires no row
-- or TRUNCATE trigger, so dropping the old table after the copy is not a DELETE.
--
-- Every row is copied once, which is the one point where a row can still be changed, because no row
-- has been sealed yet:
-- - `seq` is renumbered by `(created_at, id)`, so it follows history, and the identity moves past
--   the highest one. Nothing outside `audit_logs` stores an audit row's uuid.
-- - `tx_id` is this migration's own transaction id, which makes every copied row sealable once it
--   commits.
-- - A row written with a typed actor keeps its principal. Any other row is mapped once by
--   `legacy_actor` below, in this order: a user id makes it that `user`; a `cli/<command>` user agent
--   the `host_cli` actor `remit:<command>`; the `worker/backup` user agent the `system` actor
--   `backup.run.sweep`; an `auth.*` event with no actor `anonymous`; an event written by a public
--   token route a `public_link` actor holding its target, the document whose link was used; anything
--   else the `system` actor `legacy`.
-- - The keys that named a person or carried typed text leave `metadata`, each only on the events
--   that carried it.
--
-- The guards and the stamping trigger are created after the copy, so the copied rows keep their
-- `created_at`. Last, one `audit.log.reshaped` row records how many rows were copied and which keys
-- were removed, so the one-time rewrite is itself on the record.
CREATE TABLE audit_logs_reshaped (LIKE audit_logs INCLUDING ALL);
--> statement-breakpoint
INSERT INTO audit_logs_reshaped (
  seq, id, tx_id, event, actor_type, actor_id, on_behalf_of_type, on_behalf_of_id, session_id,
  auth_method, actor_roles, actor_user_id, actor_role, entity_id, correlation_id,
  target_entity_type, target_entity_id, metadata, ip_address, user_agent, created_at
)
OVERRIDING SYSTEM VALUE
SELECT
  row_number() OVER (ORDER BY created_at, id),
  id,
  pg_current_xact_id(),
  event,
  CASE legacy_actor
    WHEN 'typed' THEN actor_type
    WHEN 'user' THEN 'user'
    WHEN 'host_cli' THEN 'host_cli'
    WHEN 'anonymous' THEN 'anonymous'
    WHEN 'public_link' THEN 'public_link'
    ELSE 'system'
  END,
  CASE legacy_actor
    WHEN 'typed' THEN actor_id
    WHEN 'user' THEN actor_user_id::text
    WHEN 'host_cli' THEN 'remit:' || substr(user_agent, length('cli/') + 1)
    WHEN 'backup' THEN 'backup.run.sweep'
    WHEN 'anonymous' THEN NULL
    WHEN 'public_link' THEN target_entity_id
    ELSE 'legacy'
  END,
  on_behalf_of_type,
  on_behalf_of_id,
  session_id,
  CASE legacy_actor
    WHEN 'typed' THEN auth_method
    WHEN 'host_cli' THEN 'host_shell'
    WHEN 'backup' THEN 'none'
    -- A proposal is answered only after its one-time code verifies; every other public entry is the
    -- link alone.
    WHEN 'public_link' THEN
      CASE WHEN event IN ('proposal.accepted', 'proposal.rejected') THEN 'link_otp' ELSE 'link' END
  END,
  CASE legacy_actor
    WHEN 'typed' THEN actor_roles
    WHEN 'user' THEN CASE WHEN actor_role IS NOT NULL THEN ARRAY[actor_role::text] END
  END,
  actor_user_id,
  actor_role,
  entity_id,
  correlation_id,
  target_entity_type,
  target_entity_id,
  CASE
    WHEN event IN ('auth.login.failed', 'auth.password_reset.email_requested') THEN metadata - 'email'
    WHEN event = 'auth.password_reset.cli_issued' THEN metadata - ARRAY['email', 'name']
    WHEN event IN ('team.member.invited', 'team.invitation.canceled') THEN metadata - 'email'
    WHEN event = 'contract.signed' THEN metadata - 'signerEmail'
    WHEN event = 'contract.terminated' THEN metadata - 'terminationReason'
    WHEN event IN ('proposal.accepted', 'proposal.rejected') THEN metadata - 'respondentEmail'
    WHEN event IN ('attachment.added', 'attachment.removed') THEN metadata - 'filename'
    WHEN event = 'expense.exported' THEN metadata #- '{filters,search}'
    ELSE metadata
  END,
  ip_address,
  user_agent,
  created_at
FROM (
  SELECT
    audit_logs.*,
    CASE
      WHEN actor_type IS NOT NULL THEN 'typed'
      WHEN actor_user_id IS NOT NULL THEN 'user'
      WHEN user_agent LIKE 'cli/%' THEN 'host_cli'
      WHEN user_agent = 'worker/backup' THEN 'backup'
      WHEN event LIKE 'auth.%' THEN 'anonymous'
      -- The events the public token routes wrote with no actor: `/p` (`features/proposals/
      -- publicResponse.ts`), `/c` (`features/contracts/publicSigning.ts`) and `/i`
      -- (`features/payments/stripeCheckout.ts`). `/s` writes nothing but rate-limit trips.
      WHEN event IN (
        'proposal.otp.requested',
        'proposal.accepted',
        'proposal.rejected',
        'contract.signed',
        'payment.stripe.checkout_started'
      ) AND target_entity_id IS NOT NULL THEN 'public_link'
      ELSE 'legacy'
    END AS legacy_actor
  FROM audit_logs
) AS legacy;
--> statement-breakpoint
SELECT setval(pg_get_serial_sequence('audit_logs_reshaped', 'seq'), max(seq)) FROM audit_logs_reshaped;
--> statement-breakpoint
DROP TABLE audit_logs;
--> statement-breakpoint
ALTER TABLE audit_logs_reshaped RENAME TO audit_logs;
--> statement-breakpoint
ALTER SEQUENCE audit_logs_reshaped_seq_seq RENAME TO audit_logs_seq_seq;
--> statement-breakpoint
ALTER TABLE audit_logs RENAME CONSTRAINT audit_logs_reshaped_pkey TO audit_logs_pkey;
--> statement-breakpoint
ALTER INDEX audit_logs_reshaped_event_created_at_idx RENAME TO audit_logs_event_created_at_idx;
--> statement-breakpoint
ALTER INDEX audit_logs_reshaped_actor_user_id_idx RENAME TO audit_logs_actor_idx;
--> statement-breakpoint
ALTER INDEX audit_logs_reshaped_target_entity_type_target_entity_id_idx RENAME TO audit_logs_target_idx;
--> statement-breakpoint
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_actor_user_id_users_id_fk FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_update
BEFORE UPDATE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_delete
BEFORE DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
CREATE TRIGGER audit_logs_no_truncate
BEFORE TRUNCATE ON audit_logs
FOR EACH STATEMENT EXECUTE FUNCTION insert_only_guard();
--> statement-breakpoint
-- A writer cannot choose either value: the sealer trusts `tx_id` to say which transaction wrote a
-- row, and `created_at` to say when.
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
BEFORE INSERT ON audit_logs
FOR EACH ROW EXECUTE FUNCTION audit_logs_stamp_insert();
--> statement-breakpoint
INSERT INTO audit_logs (event, actor_type, actor_id, auth_method, metadata)
SELECT
  'audit.log.reshaped',
  'system',
  'migration:0015_reshape_audit_logs',
  'none',
  jsonb_build_object(
    'copiedRows', count(*),
    'removedKeys', jsonb_build_array(
      'email', 'filename', 'filters.search', 'name', 'respondentEmail', 'signerEmail',
      'terminationReason'
    )
  )
FROM audit_logs;
