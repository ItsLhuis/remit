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
  `<REMIT_AUDIT_DIR>/anchors.jsonl` (A52): `O_APPEND`, fsync, and each line carrying the SHA-256 of
  the line before it.
- **CLI.** `apps/web/scripts/audit.ts` (`remit:audit verify | adopt | rotate-key [--lost]`) and
  `apps/web/scripts/generate-audit-signing-key.ts`, with tsup entries and Dockerfile copies.

### Sealer

`audit.seal.sweep` runs on `*/5 * * * * *` in `schedules.ts`. Its BullMQ template sets
`removeOnComplete: true`, `removeOnFail: true` and `attempts: 1`.

Each pass:

1. Reads `L`, the identity sequence's last value (`audit_logs_seq_seq`), before it opens its
   transaction.
2. Opens a REPEATABLE READ transaction whose first statement takes `pg_try_advisory_xact_lock` under
   a fixed key, the horizon `h = pg_snapshot_xmin(pg_current_snapshot())` and the pass's own
   transaction id `X` (`pg_current_xact_id()`), in that order. A busy lock means another sealer or a
   restore is running, so the job returns. Holding the lock, it reads the last seal number outside
   its snapshot; a newer one than the snapshot shows means another pass committed between this
   pass's snapshot and its lock, so it returns too.
3. Compares `h` with the current epoch's last seal (A40). A lower horizon stops the job, logs an
   error and sets the stalled metric.
4. Reads the current epoch's last seal's watermark (A45).
5. Selects up to 5,000 unsealed rows above the watermark with `tx_id < h` in `seq` order, hashes
   them, inserts the seal records and loops. The handler runs at most 4 seconds per tick, so ticks
   do not pile up. A row the encoding refuses stops the pass after the rows before it are sealed;
   the error names its `seq`, never its value, and sets the stalled metric.

Each seal stores a contiguous watermark: every row that will ever exist with `seq` at or below it is
sealed. A pass reads only rows above it, by an index range on `seq`, so it never scans the whole of
`audit_logs` (A45). A late row whose `seq` is below some sealed rows but above the watermark is
still found.

The watermark cannot be the highest sealed `seq`, because a lower one can belong to a transaction
still open. It moves as follows.

- `0021_hold_audit_log_transaction_id.sql` adds a BEFORE INSERT ... FOR EACH STATEMENT trigger on
  `audit_logs` that calls `pg_current_xact_id()`. Postgres evaluates the identity's `nextval` while
  it builds each row, after the statement triggers fire, so every transaction holds its id before it
  takes a `seq`. The identity has CACHE 1, so the sequence's last value is the last `seq` handed
  out.
- Every transaction that took a `seq` up to `L` therefore holds an id below `X`. Each seal stores
  `(L, X)` as its watermark candidate. A pass whose horizon is at or above a candidate's `X` knows
  every such transaction ended before its snapshot, which sees what they committed, so every row up
  to `L` is sealed or never will exist. The bound `B` is the largest such `L` among the pass's own
  candidate and the current epoch's last seal's, and never below the stored watermark.
- The new watermark is `min(B, s - 1)`, where `s` is the smallest unsealed visible `seq` above the
  stored watermark and at or below `B`, and never below the stored watermark.
- `X` is the pass's own id, not the snapshot's `xmax`. Postgres sets `xmax` one past the latest
  completed transaction, so a younger transaction still open can sit at or above it, missing from
  the snapshot's in-progress list, and a horizon equal to `xmax` would not wait for it. In an idle
  database `h` equals `X`, so a pass cashes its own candidate at once, and the next pass with
  nothing new reads an empty index range.
- A pass that seals nothing writes no seal, so the watermark it could have stored waits for the next
  seal. The range it reads in the meantime holds only rows already sealed.

Completeness as verify checks it: proposal section 6's invariant, no row with `tx_id < h_k` in a
seal after `k`, would flag a correct sealer, because one pass writes several seals under one
horizon, and a pass stopped by its time budget or by a row it cannot encode leaves such rows to the
next pass. Verify checks two narrower bounds instead: per seal, a later seal holds no row below its
horizon at or below its last `seq`; per pass, no later seal holds a row below the horizon of a pass
that caught up. The pass records that on its last seal (`audit_seals.caught_up`, outside
`chain_hash`), reading one row past each batch to know.

Checkpoints follow Q3: 15 minutes or 5,000 sealed rows since the last checkpoint. Taking one inserts
an `evidence_checkpoints` row and appends an anchor line.

### Container placement (A37)

Proposal section 12. The `docker-compose.yml` changes:

- A top-level `secrets.remit_audit_signing_key` with
  `file: ${REMIT_AUDIT_SIGNING_KEY_PATH:-./secrets/audit-signing.key}`.
- `worker.secrets: [remit_audit_signing_key]`.
- `worker.environment.REMIT_AUDIT_SIGNING_KEY_FILE: /run/secrets/remit_audit_signing_key`.
- The anchor directory on its own host path (A52): `${REMIT_AUDIT_DIR:-./audit}:/app/audit` in
  `worker` and `${REMIT_AUDIT_DIR:-./audit}:/app/audit:ro` in `app`, with
  `REMIT_AUDIT_DIR: /app/audit` in both; no mount below the data directory.

The installer writes the key file readable only by the image's `nextjs` uid, and creates the anchor
directory owned by it. `tests/docs/packaging.test.ts` asserts that only `worker` holds the secret,
that `worker` mounts the anchor directory writable and `app` read-only, and that nothing is mounted
through the data directory.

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
