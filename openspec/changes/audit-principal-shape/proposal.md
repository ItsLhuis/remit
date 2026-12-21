# audit-principal-shape

## Product position

`audit_logs` is the record an operator, an accountant or an auditor reads to learn who did what. It
is insert-only by trigger (`apps/web/drizzle/migrations/0001_insert_only_guards.sql`). Nothing yet
proves that it is complete or unaltered. Its current shape has three defects that cannot be fixed
once rows are hash-chained (R9-6, R13-2, L1, L2), so the shape lands before the migration squash.

- **GAP-9.** `actor_user_id` declares `ON DELETE SET NULL` on an insert-only table, so deleting a
  referenced user fails on the UPDATE trigger (M20, C13-7). Ids are random UUIDs with no order, so
  no chain can be built over them.
- **Who acted.** Only "a user, or nobody" can be recorded. API and MCP calls record the token's
  creator as the actor and hide the token id in `metadata`. Jobs, public-link visitors, the
  pre-session stages of a sign-in and `remit:*` commands all write a null actor. CLI commands are
  told apart only by a `cli/...` user agent.
- **GAP-88.** `metadata` carries emails, names, file names and typed text. An undeletable row cannot
  be pseudonymized, so this conflicts with C12-3: audit rows carry ids only.

The owner settled the design in R13-Q3. Rows are written inline with no chain lock. An asynchronous
sealer chains them within seconds. Signed checkpoints are anchored outside the database (C13-1,
R13-2). An inline global chain would cap the instance at one audited transaction per transaction
time (M16: 160 tx/s at 5 ms).

Who gains:

- **Operators.** A `remit:audit verify` command that detects edits, deletions, truncation and a
  rolled-back database.
- **The restore path.** It can tell an authorized restore from an older copy put in place by other
  means.
- **Later work.** `party-erasure-retention`, `legal-entities`, `command-layer-outbox`,
  `authorization-catalog` and the hosted operator principal get a row they can fill instead of a
  table they would have to reshape.

## Scope

### In

#### 1. Principals on every row

`actor_type` is a new Postgres enum. Every value R9 2.3 names is created now, so a later change adds
no enum value to a chained table. Only the values in the first table below are written by this
change. The TypeScript actor union admits only those.

| `actor_type`  | Written today by                                                                                                                                                                                 | `actor_id`                                                                                                           | `on_behalf_of`                                                                                                             | `auth_method`                                                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `user`        | Signed-in actions; `auth.login.succeeded` and later auth events                                                                                                                                  | `users.id`                                                                                                           | -                                                                                                                          | Set on sign-in events (`password`, `password_totp`, `password_backup_code`); otherwise null until `mfa-policy` records the method on the session |
| `api_token`   | Public API (`features/api`), MCP (`features/mcp`)                                                                                                                                                | `api_tokens.id`                                                                                                      | `user`: the token's `created_by_user_id`                                                                                   | `api_token`                                                                                                                                      |
| `system`      | Worker jobs and sweeps; document emails; webhook auto-disable; Stripe webhook                                                                                                                    | The job name (`invoice.overdue.sweep`), or the integration (`stripe.webhook`)                                        | The requester, when the job's own row names one (`data_exports.requested_by_user_id`). Job payloads gain no principal here | `none`, or `provider_signature` for the Stripe webhook                                                                                           |
| `public_link` | Token routes `/i`, `/p`, `/c`, `/s`                                                                                                                                                              | Id of the row that holds the token (invoice, proposal, contract, client). Never the token: it is a bearer credential | -                                                                                                                          | `link`, or `link_otp` after a verified code                                                                                                      |
| `anonymous`   | The pre-session actor: failed sign-in at either stage, `auth.login.password_verified` while a factor is pending, password-reset request, rate-limit trips, refused 2FA disable without a session | Null; the claimed account, once resolved, is the target                                                              | -                                                                                                                          | Null                                                                                                                                             |
| `host_cli`    | `remit:backup`, `restore`, `reset-password`, `reset-data`, `seed-demo`, `rotate-encryption-key` and the new `remit:audit`                                                                        | The command (`remit:restore`)                                                                                        | -                                                                                                                          | `host_shell`                                                                                                                                     |

`host_cli` goes beyond the five types in the brief. Someone with a shell on the host is a different
trust root from the app's own scheduled jobs, and an auditor needs to tell the two apart.

Values reserved now and written only by later changes:

| `actor_type` | Written by              |
| ------------ | ----------------------- |
| `contact`    | `portal-accounts`       |
| `service`    | `authorization-catalog` |
| `scim`       | `enterprise-sso`        |
| `operator`   | Hosted control plane    |

#### 2. Row shape (R9-6)

The table is rebuilt into this shape. Everything else is dropped.

| Column                                 | Type                                               | Notes                                                                                       |
| -------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `seq`                                  | `bigint GENERATED ALWAYS AS IDENTITY`, primary key | Replaces `id uuid`                                                                          |
| `tx_id`                                | `xid8 NOT NULL`                                    | Forced to `pg_current_xact_id()` by a BEFORE INSERT trigger, so a writer cannot choose it   |
| `created_at`                           | `timestamptz NOT NULL`                             | Also forced by that trigger, to `now()`                                                     |
| `event`                                | `text NOT NULL`                                    |                                                                                             |
| `actor_type`                           | enum                                               |                                                                                             |
| `actor_id`                             | `text`                                             | Null exactly when the actor is `anonymous` (check)                                          |
| `on_behalf_of_type`, `on_behalf_of_id` | `actor_type` enum, `text`                          | Both set or both null (check)                                                               |
| `session_id`                           | `text`                                             | Better Auth's `sessions.id`, never the session token                                        |
| `auth_method`                          | `text`                                             | Values from a TypeScript union                                                              |
| `actor_roles`                          | `text[]`                                           | Snapshot of the role keys held; `text` because roles become data in `authorization-catalog` |
| `entity_id`                            | `uuid`, nullable                                   | Filled by `legal-entities`                                                                  |
| `correlation_id`                       | `text`, nullable                                   | Filled by `command-layer-outbox` and `observability-tracing`                                |
| `target_entity_type`                   | `text`                                             | Name unchanged                                                                              |
| `target_entity_id`                     | `text`                                             | Was `uuid`. Must hold any principal or resource id, including the invitation digest below   |
| `metadata`                             | `jsonb`                                            | Section 3                                                                                   |
| `ip_address`, `user_agent`             | `text`                                             |                                                                                             |

The actor, on-behalf-of, target and entity ids are ids with no foreign key and no referential
action, so a row outlives everything it names (L2, C13-7). Indexes: `(event, created_at)`,
`(actor_type, actor_id)`, `(target_entity_type, target_entity_id)`, and `tx_id` for the sealer.

**R9-6's `actor_label` (a name snapshot) is dropped.** It contradicts C12-3. A reader resolves the
name from the principal's own row, and an erased principal reads as erased.

#### 3. Ids only in metadata (C12-3, closes GAP-88)

`AuditEventMap` becomes a typed event catalog mapping each event to its metadata type, like
`JobMap`. The `AuditEvent | string` escape hatch goes away. Metadata values are limited to strings,
safe integers, booleans, null, arrays and objects of those, and are validated at write. That keeps
the canonical encoding (section 7) exact.

What each GAP-88 event records instead:

| Event                                                      | Removed             | What remains                                                                                                                                                                               |
| ---------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth.login.failed`, `auth.password_reset.email_requested` | `email`             | Target `user` id when the email resolves to an account; nothing about an unknown email (Q6)                                                                                                |
| `auth.password_reset.cli_issued`                           | `email`, `name`     | The target user id already present                                                                                                                                                         |
| `team.member.invited`, `team.invitation.canceled`          | `email`             | Target `team_invitation` with id `sha256(invitation id)`. The id is a bearer credential; its digest is not. Ids are `randomUUID()` (`lib/auth/index.ts`), so the digest cannot be reversed |
| `contract.signed`                                          | `signerEmail`       | `signatureId`; the email stays on `contract_signatures`                                                                                                                                    |
| `contract.terminated`                                      | `terminationReason` | Contract id; the reason stays on `contracts`                                                                                                                                               |
| `proposal.accepted`, `proposal.rejected`                   | `respondentEmail`   | `otpId` (Q5)                                                                                                                                                                               |
| `attachment.added`, `attachment.removed`                   | `filename`          | Attachment id, MIME type, size                                                                                                                                                             |
| `expense.exported`                                         | Free-text filters   | `searched: true`, the rule MCP's `toAuditArguments` already follows, and `filteredByCategory` instead of the category values, which are typed too (A47)                                    |
| `api_token.created`, `api_token.revoked`                   | `name`              | The token id as target                                                                                                                                                                     |
| `instance.restore.aborted`                                 | Unchanged           | Already redacted by `redactRestoreReason`; the plan re-checks it                                                                                                                           |

The data-class registry entry for `audit_logs.metadata` becomes `sensitivity: "normal"`,
`freeText: false`. `ip_address` and `user_agent` stay personal (Q7).

#### 4. Migration under the insert-only triggers (closes GAP-9)

The table is rebuilt by **copy and swap in one transaction**. `DISABLE TRIGGER` and
`session_replication_role` are never used (R12-10). DDL does not fire row or TRUNCATE triggers.

1. Create the new table.
2. `INSERT ... OVERRIDING SYSTEM VALUE SELECT` the old rows, with `seq` set to `row_number()` over
   `(created_at, id)`, so `seq` follows history; then move the identity past the maximum (A41).
   Every copied row takes `tx_id = pg_current_xact_id()`, the migration's own, which makes them
   sealable once it commits. Legacy actors are mapped once:

   | Legacy row                      | Mapped actor                      |
   | ------------------------------- | --------------------------------- |
   | `actor_user_id` set             | `user`                            |
   | `cli/<x>` user agent            | `host_cli` with `remit:<x>`       |
   | `worker/backup` user agent      | `system` with `backup.run.sweep`  |
   | `auth.*` event with no actor    | `anonymous`                       |
   | Event from a public token route | `public_link`, holder = target id |
   | Anything else                   | `system` with `actor_id` `legacy` |

   The GAP-88 keys are removed from `metadata` with jsonb `-` in the same copy. This is the one
   point where removing them is possible, because no seal exists yet.

3. Drop the old table, rename the new one, and create the indexes, the UPDATE/DELETE/TRUNCATE guards
   and the BEFORE INSERT trigger (section 2).
4. Write one `audit.log.reshaped` row with the number of rows copied and the keys removed, so the
   one-time rewrite is itself on the record.

drizzle-kit 0.31's `--custom` migration keeps the previous snapshot unchanged, so the rebuild sits
between two generated migrations, and neither is hand-edited or prompts for a rename:

1. Generated: add the new columns (nullable) and the new tables.
2. Hand-written: the copy and swap above. Its header states why.
3. Generated: drop `id`, `actor_user_id` and `actor_role`; make `seq` the primary key; set the NOT
   NULL constraints.

#### 5. One writer

`lib/audit` builds every row, and the direct inserts are migrated onto it:

- `features/trash/purge.ts`
- `features/dataExport/systemWrites.ts`
- `scripts/reset-password.ts`
- `scripts/core/audit/operationalAudit.ts`
- the raw SQL in `scripts/core/keyRotation/audit.ts`, which inserts the same built row through its
  postgres.js client

A test fails on any other insert into `audit_logs`.

The actor is a discriminated union. Each writer moves to the actor from section 1:

- MCP and the API: `api_token` actor, with the user as `on_behalf_of`.
- Jobs: their job name.
- Public routes: `public_link`.

Failure semantics and passing a transaction are Q1 and Q2.

#### 6. Sealer (worker job on `lib/jobs`)

- **Job.** `audit.seal.sweep` is added to `JobMap` and `schedules.ts` on a 5-second six-field cron.
  pg-boss schedules at second precision with `precision: 'second'`, so `job-queues` can move it
  without touching the handler. The handler lives in a feature module loaded by
  `loadWorkerFeatureModules`. It uses only `registerJobHandler`, and single flight comes from
  `pg_try_advisory_xact_lock` in Postgres, not from the queue.
- **One sealing pass.** Each pass is a REPEATABLE READ transaction:
  1. Take the horizon `h = pg_snapshot_xmin(pg_current_snapshot())`. Every transaction below `h` has
     finished, so the visible rows with `tx_id < h` are final.
  2. Select the rows with `tx_id < h` that no seal holds yet, capped at 5,000.
  3. Hash each row in `seq` order (section 7).
  4. Insert one `audit_sealed_rows` row per sealed row `(seq, seal_no, encoding_version, row_hash)`
     and one `audit_seals` row
     `(seal_no, epoch, horizon, first_seq, last_seq, row_count, rows_digest, chain_hash, sealed_at)`.
     Both tables are insert-only.
  5. Loop until caught up.
- **Order within and across seals.** Ordering is `seq` within a seal and `seal_no` across seals.
  Global `seq` order cannot hold across seals: `seq` is taken at insert, not at commit. A
  transaction that started earlier can take a higher `seq` and commit first, while a later one with
  a lower `seq` is still open. The open one's row is sealed in a later seal. Per-row seal records
  are what make that safe.
- **Completeness invariant, checked by verify.** Within an epoch, no row with `tx_id < h_k` appears
  in a seal after `k`. Because `tx_id` is forced by trigger, a row that breaks this was inserted
  around the triggers (superuser, replica role) or by a sealer bug. Either way it is reported.
- **Lag.** Only transactions that hold an xid move the horizon. A read-only `pg_dump` does not, so
  only long write transactions delay sealing. Lag and the unsealed count are exported as metrics.
- **Restore into a fresh cluster.** The new cluster's xids start below the restored rows' `tx_id`.
  `remit:restore` therefore seals the restored tail as the first seal of a new epoch before it
  writes `instance.restore.completed`.
- **Database moved by other means.** If the horizon falls below the last seal of the current epoch,
  the sealer stops and reports it instead of guessing. `remit:audit adopt` records the new epoch as
  an audited `host_cli` action, and only after verify passes.
- **Epochs (A40).** Each epoch's first seal records the new cluster's horizon. The
  horizon-below-last-seal check compares within the current epoch only.
- **Queue hygiene (A42).** On BullMQ, the sweep's jobs are removed on completion and on failure, and
  get one attempt, because the next tick is the retry. The pg-boss equivalent is a gap owned by
  `job-queues`.

#### 7. Versioned canonical encoding

The row hash is SHA-256 over a domain tag (`remit-audit-row`, version) followed by the fields of
that version in a fixed order. Each field is type-tagged and length-prefixed, and null is distinct
from empty.

| Field          | Encoded as                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------ |
| Timestamps     | Integer microseconds UTC, read from SQL. A JS `Date` would drop the microseconds Postgres stores |
| `tx_id`, `seq` | Decimal strings                                                                                  |
| `metadata`     | RFC 8785 JCS over the parsed value. The jsonb text form is not a published stable format         |

Seal hashes:

- `rows_digest` is SHA-256 over the seal's row hashes in `seq` order.
- `chain_hash` is SHA-256 over a domain tag, the previous `chain_hash` and the seal header.
- No instance identifier exists today. The genesis hash is SHA-256 over a domain tag and a random
  32-byte nonce, which seal 0 records. That hash is the chain's identity: a restore keeps it, and a
  fresh install gets a new one.

Each sealed row stores the `encoding_version` it was sealed under, and the verifier implements every
version. Adding a column means a new version that lists it; v1 rows keep verifying under v1. A test
fails when `audit_logs` has a column that the current version neither encodes nor explicitly
excludes.

#### 8. Signed checkpoints and the signing key

**Checkpoints.** A checkpoint signs a canonical body:

```text
format, instance, streams: { audit: { epoch, seal_no, last_seq, chain_hash, row_count } }, created_at, key_id
```

The signature is Ed25519. Checkpoints are stored in an insert-only `evidence_checkpoints` table. The
`streams` map exists for GAP-10 (section 11).

**When.** A checkpoint is taken on an interval (Q3) and always at backup, restore, verify and key
rotation. An idle instance takes none.

**Key source (A37).** A dedicated key file named by `REMIT_AUDIT_SIGNING_KEY_FILE` holds a 32-byte
seed, base64. In Compose it is a file secret mounted only into the `worker` service. The signing
commands (`remit:backup`, `remit:restore`, `remit:audit`) run there, and the web env schema never
declares it. Section 12 has the full placement.

- **Generation.** The installer generates the key, and so does `remit:generate-audit-signing-key`,
  alongside `generate-encryption-key`.
- **Why not derive it from `REMIT_ENCRYPTION_KEY`.** Rotating the encryption key must not orphan
  checkpoints, and one leaked secret must not grant both decryption and forgery.
- **Public keys.** `key_id` is the public key's SHA-256 fingerprint. Public keys are recorded in an
  insert-only `audit_signing_keys` table and in every anchor, so verifying needs no secret.
- **Rotation.** `remit:audit rotate-key`: the old key signs a checkpoint that names the new
  `key_id`.
- **Lost key (A38).** `remit:audit rotate-key --lost` creates a key with no endorsement, writes an
  audited `host_cli` row and appends a signed `key_reset` line to the anchor log. Verify reports the
  unendorsed key change as a warning, not as tampering.

#### 9. Anchors and the restore check

**Where checkpoints are anchored.**

- **Backup manifest (required).** `remit:backup` takes a checkpoint before `pg_dump`, so the dump
  contains its seal. It records the checkpoint and the public key in the manifest. This is archive
  format 3; restore keeps reading format 2 and reports such an archive as unanchored.
- **Anchor log.** Every checkpoint is appended to `<REMIT_DATA_DIR>/audit/anchors.jsonl`. Each line
  is hash-linked to the line before it. The log survives a database-only compromise (injection,
  leaked database credentials, a DBA) and a database restore.

**How a restore checks the anchors.**

1. Before applying, restore verifies the archive checkpoint's signature. A key that the anchor log
   does not know is flagged.
2. After `pg_restore`, the restored chain must reproduce that checkpoint. If it does not, the
   restore aborts before the app starts. `--accept-unverified-audit` overrides that, and the
   override is itself audited.
3. When the anchor log holds newer checkpoints, which is the normal case for a restore, restore:
   - records the restored and the superseded checkpoints and the pre-restore snapshot path in
     `instance.restore.completed`;
   - appends a signed `fork` line to the anchor log;
   - seals the restored tail as a new epoch (section 6).

The pre-restore replay in `scripts/core/restore/auditTrail.ts` is kept. Its rows are new rows of the
new epoch.

**The anchor log survives every restore (A39).** Archives hold the database and the storage buckets,
never `REMIT_DATA_DIR`, so the log is never in an archive. Restore only appends to it. During
`pg_restore` and the epoch seal, restore holds the sealer's advisory lock, so the running worker
cannot seal a half-restored table.

#### 10. `remit:audit verify`

The command recomputes every row hash, seal and chain, or only those after a trusted checkpoint with
`--since`. It checks every checkpoint signature and the key continuity. It compares the database
against the anchor log and, through `--anchor <archive|file>`, against further anchors.

| Finding                                  | Detected by                                                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Edit                                     | A row's hash differs; the report names its `seq`                                                             |
| Deletion                                 | A sealed-row record with no row, a seal whose count or digest differs, or a missing `seal_no`                |
| Truncation or rewrite after a checkpoint | An anchored checkpoint names a seal that is absent, or whose chain hash differs                              |
| Older restored database                  | The anchor log holds newer checkpoints and no `fork` line explains them: rolled back outside `remit:restore` |
| Late rows                                | The completeness invariant (section 6) is broken                                                             |
| Stalled sealer                           | Unsealed rows older than a threshold; reported as a warning                                                  |

Output is a summary or `--json`. Exit code 0 means verified, 1 means tampering was found, and 2
means it could not verify. Each run writes an `audit.verify.completed` row as `host_cli`.

What this does not detect: an attacker who holds both the signing key and write access to the
database can rewrite everything after the last checkpoint that left the host, and can sign new
checkpoints for it. Only anchors held elsewhere catch that: the remote backup archive today, and
later the webhook, the control plane and RFC 3161. The chain proves that what was written is
unchanged, not that the writers were honest.

#### 11. GAP-10 settled

**Recommendation:** ledger evidence and signature evidence reuse the primitive but get their own
chains. The shared parts are the sealer mechanics, the versioned encoding, the signed checkpoint,
the anchors and the verify command. Each evidence kind is its own stream with its own seal tables,
and one checkpoint signs every stream's head.

- **Why separate streams.** Retention disposal of segments differs per data class (C12-3). A volume
  spike or a stall in one stream must not delay another.
- **Why one checkpoint.** One key, one anchor flow, one verifier.

This change builds the stream-aware checkpoint format and implements only the `audit` stream. The
`ledger_entries` stream is added by `ledger-books` or `ledger-posting`; the `signatures` stream by
`contract-signing-sessions` or `signature-requests`. For `contract_signatures`, the write-once
`signed_pdf_upload_id` stays outside that stream's encoding.

Fiscal chains that a country pack requires, such as PT's per-series document hash, are not this
primitive. They are inline and per series by law (R14) and stay separate. GAP-10 closes with this
decision at `finish-change`.

#### 12. Where the signing key lives (A37)

| Process                                                                                      | Container                                                       | Key                                                                                                              |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Web server                                                                                   | `app`                                                           | Never. No secret, no mount, no env entry; its env schema does not declare it (tested)                            |
| Sealer, scheduled backup                                                                     | `worker`                                                        | `/run/secrets/remit_audit_signing_key` via a Compose file secret                                                 |
| `remit:backup`, `remit:restore`, `remit:audit verify / adopt / rotate-key`                   | `worker`: `docker compose exec -w /app worker pnpm remit:<cmd>` | The same secret. The worker image extends the runner, so `/app/scripts/dist` and `/app/package.json` are present |
| `remit:reset-password`, `remit:seed-demo`, `remit:reset-data`, `remit:rotate-encryption-key` | `app`, unchanged                                                | Not needed: they write audit rows and never sign                                                                 |

No signing command runs in the `app` container. Run there, a signing command finds no key and
refuses, naming the worker command. The key file lives outside `REMIT_DATA_DIR` (default
`./secrets/audit-signing.key`), because the data directory is mounted into `app`. The `app` service
mounts `<REMIT_DATA_DIR>/audit` read-only, so a compromised web process cannot rewrite the anchor
log.

Known limit: in development, `pnpm dev` loads the root `.env` into the web process, so that process
may receive the key file's path, though never the key. The guarantee holds for the Compose topology.
An ESLint import boundary keeps the key loader out of `app/`, and out of `features/` except the
sealer's job module.

### Out

- The command layer and outbox (`command-layer-outbox`). Mutations that write outside a transaction
  keep doing so (Q1).
- `legal-entities`, which fills `entity_id`.
- `correlation_id` producers.
- Retention disposal of sealed segments (`party-erasure-retention`, C12-3).
- RFC 3161 time stamps (C4-2).
- Webhook and control-plane anchors.
- The migration squash (`migration-squash`).
- Recording the sign-in method on sessions (`mfa-policy`).
- `activity_logs` (Q4).
- Fiscal chains (R14).
- Any audit-reading UI, which goes through the design gate.
- Moving job queues: the sealer only uses the `lib/jobs` interface.

## Capabilities touched

- `audit-trail` (new): row shape, ids-only metadata, the single writer, the canonical encoding and
  chain hashes, and the streams of evidence (GAP-10).
- `audit-actors` (new): the principal each writer records.
- `audit-sealing` (new): sealing, checkpoints, the signing key and the anchor log.
- `audit-verification` (new): `remit:audit verify` and its findings.
- `audit-chain-operations` (new): key rotation, adoption, and the backup and restore anchoring.
- `authentication-audit` (`openspec/specs/authentication-audit/spec.md`).
- `data-classification` (`openspec/specs/data-classification/spec.md`).

## Spec impact

- **Added**, split across five specs by the 300-line rule (A49):
  - `audit-actors`: every audit row names its principal.
  - `audit-trail`: audit metadata carries ids only; an audit write fails with the transaction it
    belongs to (Q1, Q2).
  - `audit-sealing`: audit rows are sealed within seconds; checkpoints are signed and anchored
    outside the database.
  - `audit-verification`: verification detects edits, deletions, truncation and rollback.
  - `audit-chain-operations`: restore checks the archive's checkpoint and records the fork.
- **Modified:**
  - `authentication-audit`: before a session exists, the actor is `anonymous` and the claimed
    account is the target; a failed sign-in no longer records the email.
  - `data-classification`: the `audit_logs` declaration, plus the new seal, checkpoint and key
    tables.
  - `proposals` gains `responded_by_email` (Q5).
  - Rules and docs: the audit paragraphs of `.agents/rules/security.md`, the insert-only list in
    `.agents/rules/database.md`, the audit section of `docs/architecture/ARCHITECTURE.md`, the
    backup, restore, install and upgrade runbooks (signing commands move to the `worker` container),
    `apps/web/scripts/README.md`, `docker-compose.yml`, the installer and the install workflow.
- **Removed:** the `string` escape hatch on audit events.
- **Unchanged behaviour that must survive:**
  - Every event name, and when it is written.
  - The readers that use the log as state keep working: document-email dedupe, late-fee origin, the
    MCP settings list and the seeded numbering. They read event, target and id or code metadata.
  - Rate-limit trip windowing.
  - The pre-restore audit replay.
  - The UPDATE/DELETE/TRUNCATE guards on `audit_logs`. They extend to the new tables.

### Gate 1 decisions

Q1 to Q7 were accepted as recommended.

- **Q1 Inline writes (R13-Q3).** The new writer, `writeAuditEntry(executor, event, input)` (named
  apart from today's `writeAudit` so the two coexist while writers convert; `design.md`), takes a
  transaction or the database. Every writer that already runs a transaction passes it: purge,
  data-export expiry, reset-password, reset-data, restore, key rotation's per-table step, seed-demo,
  and mutations whose writes already sit in one. Making every mutation one transaction is
  `command-layer-outbox`'s job.
- **Q2 Failure semantics follow atomicity.**
  - Inside a passed transaction, a failed insert throws and rolls the business write back.
  - The auth pipeline (sign-in stages, rate-limit trips, refused 2FA disable, password-reset
    request) uses an explicit `writeAuditBestEffort` that logs and counts
    `remit_audit_write_failures_total`.
  - Post-commit callers with no transaction yet stay best-effort with the same counter until
    `command-layer-outbox`.
- **Q3 Checkpoint interval.** Every 15 minutes or every 5,000 sealed rows, whichever comes first,
  only when new seals exist, plus the forced points in section 8.
- **Q4.** `activity_logs` stays out of scope.
- **Q5.** `proposals` gains `responded_by_email` (personal, following the proposal's retention),
  written in the response transaction.
- **Q6.** A failed sign-in for an unknown email records nothing about the claimed identity.
- **Q7.** `ip_address` and `user_agent` stay, classed personal, disposed of with sealed segments by
  retention, never per row.

### Gate 1 amendments

- **A37 The web server process never receives the signing key.** Compose and `next.config.mjs` both
  read the root `.env`, so the key is read from a file named by `REMIT_AUDIT_SIGNING_KEY_FILE` and
  mounted only into the containers that sign. The plan names the container each signing `remit:*`
  command runs in. Where one runs in the app image, the plan states how the key reaches only that
  invocation, or records the narrower guarantee as a known limit. A test fails if the web env schema
  declares the key.
- **A38 `remit:audit rotate-key --lost`.** It creates a key with no endorsement from the old one,
  writes an audited `host_cli` row and a signed `key_reset` line in the anchor log. Verify reports
  the unendorsed key change as a warning, not as tampering.
- **A39 A restore never replaces or truncates `<REMIT_DATA_DIR>/audit/anchors.jsonl`.** Backup
  archives leave it out, or restore ignores it. A test restores an archive taken before newer
  checkpoints and finds the anchor log unchanged apart from the appended `fork` line.
- **A40 Epochs.** Each epoch's first seal records the new cluster's horizon. The sealer's
  horizon-below-last-seal check compares within the current epoch only.
- **A41 Copy.** The copy assigns `seq` explicitly with `OVERRIDING SYSTEM VALUE` and `row_number()`
  over `(created_at, id)`, then moves the identity past the maximum. It sets `tx_id` to the
  migration's own `pg_current_xact_id()`. Nothing outside `audit_logs` may store an audit row's
  uuid; if something does, stop and ask. (Checked at planning: nothing does. The only uses are
  read-time: the MCP settings list key, three integration tests and an e2e fixture.)
- **A42 The sweep on both queues.** `precision: 'second'` is confirmed on the pinned pg-boss 12.40.1
  in the job-queue guard suite. On BullMQ the sweep's jobs are removed on completion and on failure.
  The sweep's job retention on pg-boss is registered as a gap owned by `job-queues`.
- **A46 Token names leave the audit row.** The owner decided during task 9 that `api_token.created`
  and `api_token.revoked` drop `name`, the text the token's creator typed, and the copy scrubs it
  from the legacy rows of both events, so `audit_logs.metadata` carries ids and closed values only.
- **A47 Expense category filters leave the audit row.** The owner decided during task 9 that
  `expense.exported` stops recording `filters.categories`: categories are free text a person types
  (`expenses.category`), so the entry records `filteredByCategory: true|false`, the rule `searched`
  follows, and the copy scrubs `filters.categories` from the legacy rows and lists it among the
  removed keys.
- **A48 Host paths are technical values.** The owner decided during task 9 that the filesystem paths
  and archive locations a host command records (`instance.restore.*` `archivePath` and
  `snapshotPath`, `instance.backup.completed` and `instance.key_rotation.backup_reencrypted`
  `archive`, `instance.key_rotation.*` `backupPath`) stay in metadata as technical-format values,
  not typed text, as `data-classification` states for other technical values.

Taken by the owner at close:

- **A49 Five audit specs.** `audit-trail`, `audit-actors`, `audit-sealing`, `audit-verification` and
  `audit-chain-operations` are accepted as split by the 300-line rule; Capabilities touched and Spec
  impact name all five.
- **A50 Completeness and watermark accepted.** The completeness rule based on
  `audit_seals.caught_up` and the watermark mechanism recorded in `design.md` are accepted. A test
  fails when the `audit_logs` identity's cache is not 1 or the statement-level xid trigger is
  missing.
- **A51 No history rewrite.** The sort fix inside `a308207` and the commits where the single-writer
  test failed stay as they are; `finish-change` runs the full suite.
- **A52 The anchor directory leaves the data directory (closes GAP-131).** It moves to its own host
  path, `REMIT_AUDIT_DIR` (default `./audit` beside `data`), created by `install.sh` and
  `upgrade.sh` and owned by uid 1001, mounted read-write into `worker` and read-only into `app` at
  the path the code reads, so neither container can replace it with a link. The packaging test, the
  deploy docs including `docs/deploy/coolify-and-dokploy.md`, GAP-130's wording and the audit specs
  follow, and the GAP-131 row is removed.
- **A53 Redis counters need a Postgres form.** A gap owned by `job-queues`: the Redis counters
  `remit:metrics:scheduled_jobs`, `remit:metrics:audit_write_failures` and
  `remit:metrics:audit_sealer` need a Postgres form before Redis leaves (GAP-125), or `/api/metrics`
  loses them.
- **A54 Upgrade notes.** `CHANGELOG.md` Unreleased names the migrations this change adds, the
  signing key `upgrade.sh` creates, the key created by hand on panel hosts (GAP-130), the worker
  refusing to start without it, and the signing commands now run in the worker.

## Open questions

## Gate 1

approved
