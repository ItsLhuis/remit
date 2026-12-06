# audit-principal-shape — design

The change spans three capabilities: `audit-trail` (new), `authentication-audit` and
`data-classification`. It has no UI. The proposal fixes the what; this file fixes the order and the
code paths.

## Approach

### Expand, convert, contract

Every commit must typecheck, and about 60 writer sites read today's `audit_logs` columns. So the
table changes in three steps:

1. **Expand (task 2).** A generated migration adds the `audit_actor_type` enum and the new columns,
   all nullable: `seq` identity, `tx_id` with default `pg_current_xact_id()`, `actor_type`,
   `actor_id`, `on_behalf_of_type`, `on_behalf_of_id`, `session_id`, `auth_method`, `actor_roles`,
   `entity_id`, `correlation_id`. `target_entity_id` becomes `text`. The old columns stay.
2. **Convert (tasks 3 to 8).** `lib/audit` gains `writeAuditEntry(executor, event, input)` and
   `writeAuditEntryBestEffort(event, input)`. They fill the new columns and leave the old ones null,
   except `actor_user_id`, which still gets a `user` actor's id so the not-yet-converted readers
   keep working. Writers move over in groups. The old `writeAudit(event, options)` stays callable
   until its last caller is gone.
3. **Contract (task 9).** Two migrations:
   - **Hand-written** (`drizzle-kit generate --custom`, which keeps the previous snapshot unchanged;
     checked in drizzle-kit 0.31.11 `bin.cjs`, `preparePgMigrationSnapshot`). It runs the copy and
     swap. Rows that already have an `actor_type` keep their new columns; the rest take the legacy
     mapping. `seq` is set with `OVERRIDING SYSTEM VALUE` from `row_number()` over
     `(created_at, id)`, then the identity is set past the maximum. `tx_id` is
     `pg_current_xact_id()`. GAP-88 keys are scrubbed. The table then gets its guards and the BEFORE
     INSERT trigger that forces `tx_id` and `created_at`, and the `audit.log.reshaped` row is
     written.
   - **Generated.** Drops `id`, `actor_user_id` and `actor_role`, makes `seq` the primary key and
     sets `actor_type` and `tx_id` NOT NULL. A diff that only drops columns does not prompt for
     renames.

   The copy recreates the table under a temporary name with `LIKE ... INCLUDING ALL`, then renames
   the table, its indexes, its constraints and its identity sequence back to the names in the
   snapshot. Task 9's integration test compares the catalog to what the snapshot says.

### Module layout

- **`apps/web/lib/audit/`.** The writer, the actor union, the `AuditEventMap` catalog, the metadata
  validator and the row builder. The postgres.js raw path in `scripts/core/keyRotation/audit.ts`
  inserts the same built row.
- **`apps/web/features/auditChain/`,** a new closed feature:
  - `services/` holds pure functions:
    - `encoding.ts`: canonical row encoding by version, and JCS.
    - `chain.ts`: row, seal and genesis hashes.
    - `checkpoint.ts`: the canonical checkpoint body, signing input and anchor lines.
    - `verify.ts`: findings from rows, seals, checkpoints and anchors.
  - `systemWrites.ts`: the sealing pass and checkpoint inserts, under the advisory lock.
  - `queries.ts`: reads for verify.
  - `jobs.ts`: registers `audit.seal.sweep`.
  - `server.ts`: the door that the CLI and backup/restore use.
- **`apps/web/lib/auditChain/signingKey.ts`.** Reads `REMIT_AUDIT_SIGNING_KEY_FILE` directly, never
  through `lib/config/envSchema.ts`. An ESLint `no-restricted-imports` boundary allows it only in
  `features/auditChain/jobs.ts`, `features/auditChain/server.ts` (signing paths) and `scripts/**`.
- **`apps/web/lib/auditChain/anchorLog.ts`.** Append-only writes to
  `<REMIT_DATA_DIR>/audit/anchors.jsonl`: `O_APPEND`, fsync, and each line carrying the SHA-256 of
  the line before it.
- **CLI.** `apps/web/scripts/audit.ts` (`remit:audit verify | adopt | rotate-key [--lost]`) and
  `apps/web/scripts/generate-audit-signing-key.ts`, with tsup entries and Dockerfile copies.

### Sealer

`audit.seal.sweep` runs on `*/5 * * * * *` in `schedules.ts`. Its BullMQ template sets
`removeOnComplete: true`, `removeOnFail: true` and `attempts: 1`.

Each pass:

1. Takes `pg_try_advisory_xact_lock` under a fixed key in a REPEATABLE READ transaction. A busy lock
   means another sealer or a restore is running, so the job returns.
2. Reads the horizon, `pg_snapshot_xmin(pg_current_snapshot())`.
3. Compares it with the current epoch's last seal (A40). A lower horizon stops the job, logs an
   error and sets the stalled-epoch metric.
4. Reads the current epoch's last seal's watermark (A45).
5. Selects up to 5,000 unsealed rows above the watermark and below the horizon in `seq` order,
   hashes them, inserts the seal records and loops. The handler runs at most 4 seconds per tick, so
   ticks do not pile up.

Each seal stores a contiguous watermark: every row with `seq` at or below it is sealed. A pass reads
only rows above it, by an index range on `seq`, so it never scans the whole of `audit_logs` (A45). A
late row whose `seq` is below some sealed rows but above the watermark is still found.

`audit_sealed_rows` has `seq` as its primary key, so a row can never be sealed twice, whatever the
advisory lock does (A44).

Checkpoints follow Q3: 15 minutes or 5,000 sealed rows since the last checkpoint. Taking one inserts
an `evidence_checkpoints` row and appends an anchor line.

### Container placement (A37)

Proposal section 12. The `docker-compose.yml` changes:

- A top-level `secrets.remit_audit_signing_key` with
  `file: ${REMIT_AUDIT_SIGNING_KEY_PATH:-./secrets/audit-signing.key}`.
- `worker.secrets: [remit_audit_signing_key]`.
- `worker.environment.REMIT_AUDIT_SIGNING_KEY_FILE: /run/secrets/remit_audit_signing_key`.
- In `app`, an extra `${REMIT_DATA_DIR:-./data}/audit:/app/data/audit:ro` volume.

The installer writes the key file readable only by the image's `nextjs` uid.
`tests/docs/packaging.test.ts` asserts that only `worker` holds the secret and that `app` mounts the
anchor directory read-only.

An existing instance upgrading to this release gets its key file before the new Compose file is used
(A43). The host upgrade path (`scripts/host/upgrade.sh`) creates it when it is missing, before
`docker compose up -d`, and `docs/operations/UPGRADE.md` says so. Task 16 states what
`docker compose up` does when the secret file is missing and tests it. The packaging test asserts
that the upgrade path creates the key.

### Restore ordering

1. Verify the archive checkpoint's signature (fails closed).
2. Take the sealer's advisory lock as a session lock.
3. `pg_restore`.
4. Run the post-restore migrations.
5. Verify the restored chain against the archive checkpoint. On failure, abort unless
   `--accept-unverified-audit` is given, and record that override.
6. Seal the restored tail as the first seal of a new epoch.
7. Replay the pre-restore audit trail.
8. Append the signed `fork` line.
9. Write `instance.restore.completed`.
10. Release the lock.

The archive never contains `REMIT_DATA_DIR`, so the anchor log is never in an archive. Restore only
appends to it (A39).

## Alternatives rejected

- **Global `seq` order, or chain membership by xid ranges with no per-row seal records.** `seq` is
  taken at insert, not at commit, so a lower `seq` can commit after a higher one has been sealed.
  Xid ranges break when a restore moves the database to a fresh cluster, where xids start lower than
  the restored rows'.
- **A single migration that alters the table in place.** The backfill needs UPDATE, which the
  insert-only guard refuses, and lifting the guard is banned (R12-10).
- **One migration that drops and recreates the table under the same name.** drizzle-kit prompts
  interactively for create-or-rename, which an agent cannot answer, and a `--custom` migration
  cannot carry schema changes into the snapshot.
- **Converting every writer in the schema task.** That is one commit of about 60 sites across auth,
  public routes, mutations, jobs and scripts, too large to review as one step.
- **Deriving the signing key from `REMIT_ENCRYPTION_KEY`, or passing it in `.env`.** Rotation would
  orphan checkpoints, and `.env` reaches the web process through Compose interpolation and
  `next.config.mjs` (A37).
- **A Merkle tree (immudb).** Remit's verifiers are the operator's command and restore, which can
  afford a linear replay between checkpoints (R13 3.5).
- **A keyed digest for unknown sign-in emails.** Q6.

## UI

n/a. No screen reads the new columns. The MCP settings list keeps its current rows, read by actor
instead of by `metadata.apiTokenId`.

## Gate 2 amendments

- A43 An existing instance upgrading to this release gets its signing key file created before the
  new Compose file is used, through the installer's upgrade path and `docs/operations/UPGRADE.md`.
  Task 16 states what `docker compose up` does when the secret file is missing and tests it, and the
  packaging test asserts that the upgrade path creates the key.
- A44 `audit_sealed_rows` has `seq` as its primary key, so a row can never be sealed twice whatever
  the lock does. Task 11's concurrent-pass test also asserts that constraint.
- A45 A sealing pass never scans the whole of `audit_logs`. Each seal stores a contiguous watermark
  (every row with `seq` at or below it is sealed) and the pass reads only rows above it. Task 11
  adds an integration test on a table with at least 100,000 sealed rows showing, by `EXPLAIN`, that
  a pass with nothing new uses an index range above the watermark and no sequential scan of
  `audit_logs`, and that a late row with a `seq` below sealed ones is still found.

## Gate 2

approved
