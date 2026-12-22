# audit-principal-shape — tasks

Each task is one commit whose body contains `Change: audit-principal-shape, task <n>`. Tick the box
in the same commit. A ticked box is a claim; `next-step` checks it against `git log`.

Integration tests need `pnpm database:test:up` and `pnpm database:test:migrate`. `IT` below stands
for `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts`. Each task also
passes `pnpm lint` and `pnpm typecheck`. Each task that changes behaviour adds its requirement to
`openspec/specs/audit-trail/spec.md` with `write-spec`; task 3 creates that spec.

- [x] 1. Prove second-precision schedules on pg-boss and register the pg-boss retention gap
  - Do: in `apps/web/tests/job-queue/`, add a fast correctness proof on the pinned pg-boss 12.40.1:
    `schedule(name, '*/5 * * * * *', null, { precision: 'second' })` produces one job per 5-second
    occurrence, at least 3 in 16 s. Add a `backlog.md` gap owned by `job-queues`: the
    `audit.seal.sweep` jobs need completion and failure retention on pg-boss matching BullMQ's
    `removeOnComplete` / `removeOnFail: true` (A42).
  - Done when: the proof passes on pg-boss, and the new gap row exists with owner `job-queues`.
  - Verify: `IT tests/job-queue/secondPrecisionSchedule.integration.test.ts` and
    `pnpm exec vitest run tests/docs`

- [x] 2. Expand `audit_logs` with the principal and ordering columns
  - Do:
    - In `apps/web/database/schema/auditLogs.ts`, add the `audit_actor_type` enum with every value
      from proposal section 1, including the reserved ones.
    - Add columns: `seq` (bigint identity) and `tx_id` (xid8, default `pg_current_xact_id()`), both
      filled for existing rows by the ADD COLUMN; and, nullable, `actor_type`, `actor_id`,
      `on_behalf_of_type`, `on_behalf_of_id`, `session_id`, `auth_method`, `actor_roles text[]`,
      `entity_id uuid`, `correlation_id`.
    - Change `target_entity_id` to `text`. Keep every old column.
    - Run `pnpm database:generate`, never hand-editing its output.
    - Declare the new columns in `apps/web/database/dataClasses/auditLogs.ts`.
  - Done when: the migration applies to a database that holds rows. The new columns exist and are
    nullable. Existing writers and readers still pass. The data-class registry test is green.
  - Verify: `pnpm database:test:migrate`,
    `IT database/__tests__/auditLogsExpand.integration.test.ts lib/audit` (the new test asserts the
    columns, their nullability and that the UPDATE guard still refuses) and
    `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`

- [x] 3. Add the actor-typed writer to `lib/audit`
  - Do:
    - `writeAuditEntry(executor, event, input)` inserts through the transaction or database it is
      given and throws on failure.
    - `writeAuditEntryBestEffort(event, input)` logs and counts `remit_audit_write_failures_total`
      (`lib/metrics`).
    - `AuditActor` is a discriminated union of `user`, `api_token`, `system`, `public_link`,
      `anonymous` and `host_cli`, with the fields from proposal section 1. A `user` actor also fills
      `actor_user_id` until task 9.
    - `AuditEventMap` is a typed catalog (event → metadata type), and metadata values are validated
      at runtime (strings, safe integers, booleans, null, arrays and objects of those).
    - One row builder, exported for the raw postgres.js path.
    - Create `openspec/specs/audit-trail/spec.md` with the principal and ids-only requirements.
  - Done when:
    - Unit tests cover each actor's columns, the on-behalf-of pairing and the `anonymous` ⇔ null
      `actor_id` rule.
    - Non-integer numbers and non-plain values are refused.
    - A failed insert throws from `writeAuditEntry` and is counted by the best-effort variant.
    - An integration test shows an entry rolled back with its transaction.
  - Verify: `pnpm exec vitest run apps/web/lib/audit` and `IT lib/audit`

- [x] 4. Convert the auth pipeline and rate-limit writers
  - Do:
    - Move `lib/auth/authAudit.ts`, `lib/auth/auditContext.ts`, `lib/auth/totpReconfigure.ts`, the
      audited branches of `app/api/auth/[...all]/route.ts` and `writeRateLimitTripAudit` (every trip
      site goes through it) onto `writeAuditEntryBestEffort`.
    - Before a session exists, the actor is `anonymous` and the claimed account is the target. A
      session makes the actor `user`, with the sign-in `auth_method`.
    - `auth.login.failed` and `auth.password_reset.email_requested` drop `email`. The account, when
      it resolves, becomes the target; an unknown email records nothing (Q6).
    - Update `openspec/specs/authentication-audit/spec.md` and the audit paragraphs of
      `.agents/rules/security.md`.
  - Done when: the auth audit tests assert actor type, target and auth method for every stage, and
    that no audit row from these paths carries an email.
  - Verify:
    `pnpm exec vitest run apps/web/lib/auth 'apps/web/app/api/auth' apps/web/__tests__/proxy.test.ts apps/web/lib/audit`
    and `IT lib/audit lib/auth`

- [x] 5. Convert token-authenticated, public-link and team writers, and record proposal respondents
  - Do:
    - `features/api/handleApiRequest.ts` and `features/mcp/*` write an `api_token` actor on behalf
      of the token's creator, and `apiTokenId` leaves `metadata`.
    - `features/settings/mcp/queries.ts` reads the token from `actor_id`.
    - Public routes (`/i` pay and `features/payments/stripeCheckout.ts`, `/p`, `/c`, `/s`;
      `features/contracts/publicSigning.ts`, `features/proposals/publicResponse.ts`) write a
      `public_link` actor holding the token row's id, with `link` or `link_otp`.
    - `contract.signed` drops `signerEmail`.
    - Add `proposals.responded_by_email` with `pnpm database:generate` and its data class
      (personal), written in the response transaction. `respondentEmail` leaves the audit row (Q5).
    - `features/team/mutations.ts`: invitation events target `team_invitation` with
      `sha256(invitation id)` and drop `email`.
  - Done when: tests show each actor, no email in any of these rows, the MCP settings list unchanged
    for the owner, and the responded email stored on the proposal.
  - Verify:
    `pnpm exec vitest run apps/web/features/api apps/web/features/mcp apps/web/features/settings/mcp apps/web/features/contracts apps/web/features/proposals apps/web/features/team 'apps/web/app/(public)'`
    and `IT features/proposals features/contracts`

- [x] 6. Convert the signed-in mutations of the document features
  - Do: move `features/{invoices,creditNotes,proposals,contracts,payments,recurringInvoices}`
    `mutationContext.ts` and their mutations to a `user` actor (`session_id`, `actor_roles`),
    passing the transaction wherever the business write already runs in one (Q1).
    `contract.terminated` drops `terminationReason`.
  - Done when: each feature's audit tests assert the actor and the session id, and an in-transaction
    write rolls back with its entry.
  - Verify:
    `pnpm exec vitest run apps/web/features/invoices apps/web/features/creditNotes apps/web/features/proposals apps/web/features/contracts apps/web/features/payments apps/web/features/recurringInvoices`
    and `IT features/invoices features/creditNotes`

- [x] 7. Convert the remaining signed-in mutations
  - Do:
    - Move
      `features/{clients,leads,projects,tasks,timeTracking,expenses,attachments,templates,activityLog,trash,dataExport,reports}`
      mutations and `features/settings/*/mutations.ts` to a `user` actor, passing transactions where
      they exist.
    - `attachment.added` and `attachment.removed` drop `filename`.
    - `expense.exported` records `searched: true` instead of free text.
  - Done when: the touched features' tests assert the actor, and none of these rows carries a file
    name, an email or typed text.
  - Verify:
    `pnpm exec vitest run apps/web/features/clients apps/web/features/leads apps/web/features/projects apps/web/features/tasks apps/web/features/timeTracking apps/web/features/expenses apps/web/features/attachments apps/web/features/templates apps/web/features/activityLog apps/web/features/trash apps/web/features/dataExport apps/web/features/reports apps/web/features/settings`

- [x] 8. Convert system and host writers to one row builder
  - Do:
    - Jobs and system paths write a `system` actor named by the job, with the requester as
      `on_behalf_of` when the row names one (`data_exports.requested_by_user_id`). This covers every
      `pdfRenderJob.ts`, `features/invoices/jobs.ts`, `lateFees.ts`,
      `features/recurringInvoices/jobs.ts`, `features/dataExport/jobs.ts`,
      `features/reports/pdfRenderJob.ts`, `features/webhooks/delivery.ts`,
      `features/email/documentEmail.ts`, and `features/payments/stripeWebhook.ts` (`stripe.webhook`,
      `provider_signature`).
    - `features/trash/purge.ts` and `features/dataExport/systemWrites.ts` pass their transaction.
    - `scripts/core/audit/operationalAudit.ts`, `scripts/reset-password.ts`, the key-rotation raw
      SQL, restore, seed-demo, reset-data and `executeBackup.ts` write `host_cli` from the CLI and
      `system` `backup.run.sweep` from the worker, through the task 3 builder.
    - `auth.password_reset.cli_issued` drops `email` and `name`.
    - Update `apps/web/tests/e2e/support/backupFixture.ts` to count by actor.
  - Done when: no call to the old `writeAudit` and no direct `insert(auditLogs)` remains outside
    `lib/audit`, and the touched tests assert the actors.
  - Verify: `pnpm exec vitest run apps/web/features apps/web/scripts`, `IT features scripts`, and
    `git grep -nE "insert\((schema\.)?auditLogs\)|INSERT INTO audit_logs|writeAudit\(" -- apps/web ':!apps/web/lib/audit' ':!**/__tests__/**'`
    printing nothing (task 9 moves the test fixtures)

- [x] 9. Contract `audit_logs`: copy and swap, then drop the legacy columns (closes GAP-9, GAP-88)
  - Do:
    - `drizzle-kit generate --custom` for the copy and swap (design "Expand, convert, contract",
      A41). Its header states why it is hand-written. It must not use `DISABLE TRIGGER` or
      `session_replication_role`.
    - Then edit the schema and run `pnpm database:generate` for the drops, the `seq` primary key and
      the NOT NULL constraints.
    - Delete the old `writeAudit`, the `string` event hatch and the `actor_user_id` fill.
    - Move the readers and tests that used `auditLogs.id` to `seq`.
    - Move the test fixtures that insert audit rows directly (`features/trash`, `features/clients`)
      onto the writer.
    - Add a test that fails on any insert into `audit_logs` outside `lib/audit`.
    - Finalize the `audit_logs` data-class entry (`metadata` normal, not free text), and update the
      statements that call it free text: `openspec/specs/data-classification/spec.md` and
      `.agents/rules/database.md`.
  - Done when: an integration test proves all of the following.
    - Legacy rows are copied with `seq` following `(created_at, id)` and the identity past the
      maximum.
    - Every copied row has the migration's `tx_id`.
    - Actors are mapped per proposal section 4, and the GAP-88 keys are gone.
    - One `audit.log.reshaped` row exists.
    - UPDATE, DELETE and TRUNCATE are still refused.
    - A supplied `tx_id` or `created_at` is overwritten by the trigger.
    - Deleting a user referenced by an audit row succeeds (M20).
    - Table, index, constraint and sequence names match the snapshot.
  - Verify: `pnpm database:test:migrate`,
    `IT lib/audit/__tests__/contractMigration.integration.test.ts lib/audit` and
    `pnpm exec vitest run apps/web/lib/audit apps/web/database`

- [x] 10. Canonical encoding and chain hashes (pure)
  - Do:
    - In `apps/web/features/auditChain/services/`, add `encoding.ts`: encoding v1, with type-tagged,
      length-prefixed fields, timestamps in microseconds, decimal `seq` and `tx_id`, and JCS
      metadata.
    - Add `chain.ts`: row hash, `rows_digest`, seal and `chain_hash`, and the genesis hash from a
      nonce.
    - Add `checkpoint.ts`: the canonical checkpoint body with its `streams` map, the signing input
      and the hash-linked anchor lines.
    - Add a test that fails when an `audit_logs` column is neither encoded by the current version
      nor listed as excluded.
  - Done when: fixed test vectors pin every hash, null and empty encode differently, and a v1 row
    still hashes the same after a column is added to the table.
  - Verify: `pnpm exec vitest run apps/web/features/auditChain/services`

- [x] 11. The sealer and its seal tables
  - Do:
    - Add the `audit_seals` (with `epoch`, `horizon` and the contiguous `watermark`, A45) and
      `audit_sealed_rows` (`seq` as its primary key, A44) schemas with `pnpm database:generate`, and
      their insert-only guards in a hand-written migration.
    - `features/auditChain/systemWrites.ts` holds the sealing pass (design "Sealer"): seal 0 with
      the genesis nonce, the epoch horizon check within the current epoch (A40), a stop with an
      error when the horizon moves backwards, reads only above the current epoch's watermark (A45),
      and the unsealed-count and lag metrics.
    - `audit.seal.sweep` is in `JobMap`, `JOB_NAME_KEYS` and `schedules.ts` (`*/5 * * * * *`,
      `removeOnComplete: true`, `removeOnFail: true`, `attempts: 1`). `features/auditChain/jobs.ts`
      registers it, and `apps/worker/core/loadWorkerFeatureModules.ts` loads it.
    - Data classes, the domain-data inventory and the instance-export table list
      (`features/dataExport/services/exportInstanceTables.ts`) for the new tables.
  - Done when: integration tests prove all of the following.
    - Rows below the horizon are sealed in `seq` order.
    - A row of a still-open transaction with a lower `seq` lands in a later seal (the out-of-order
      commit case).
    - Two concurrent passes never seal a row twice, and `audit_sealed_rows` refuses a second record
      for the same `seq` by its primary key (A44).
    - A horizon below the current epoch's last seal stops the job.
    - The seal tables refuse UPDATE, DELETE and TRUNCATE.
    - On a table with at least 100,000 sealed rows, `EXPLAIN` of a pass with nothing new shows an
      index range above the watermark and no sequential scan of `audit_logs`, and a late row with a
      `seq` below sealed ones is still found (A45).
  - Verify: `pnpm database:test:migrate`, `IT features/auditChain` and
    `pnpm exec vitest run apps/web/lib/jobs apps/worker`

- [x] 12. Signing key, checkpoints and the anchor log (A37)
  - Do:
    - `lib/auditChain/signingKey.ts` reads the Ed25519 seed from `REMIT_AUDIT_SIGNING_KEY_FILE`, and
      an ESLint boundary limits its importers (design "Module layout").
    - Add the `audit_signing_keys` and `evidence_checkpoints` schemas with guards.
    - The sealer takes checkpoints per Q3, through `lib/auditChain/anchorLog.ts`.
    - Add the `remit:generate-audit-signing-key` script.
    - Add a test that fails if `lib/config/envSchema.ts` declares `REMIT_AUDIT_SIGNING_KEY` or
      `REMIT_AUDIT_SIGNING_KEY_FILE`.
    - The worker refuses to start without a readable key file.
    - `pnpm dev:setup` and `.env.example` point at a dev key outside `data/`. Every CI workflow that
      starts the worker generates one.
    - Data classes, the domain-data inventory and the instance-export table list for the two new
      tables.
  - Done when:
    - Checkpoints verify with the stored public key.
    - The anchor log only grows, and each line names its predecessor's hash.
    - Importing the key loader from `app/` fails lint.
    - The env-schema test is green, and fails if the key is added.
  - Verify: `pnpm lint`,
    `pnpm exec vitest run apps/web/lib/auditChain apps/web/lib/config apps/web/features/auditChain`
    and `IT features/auditChain`

- [x] 13. `remit:audit verify`
  - Do:
    - `features/auditChain/services/verify.ts` (pure) and `queries.ts`.
    - `apps/web/scripts/audit.ts` with `verify [--since] [--anchor <archive|file>] [--json]`: exit 0
      verified, 1 tampering, 2 cannot verify. It writes `audit.verify.completed` as `host_cli` and
      takes a checkpoint.
    - Add the tsup entry and the Dockerfile copy.
  - Done when: integration tests that tamper as a superuser report each case.
    - An edited row, by its `seq`.
    - A deleted row.
    - A deleted seal.
    - A truncated tail against an anchored checkpoint.
    - An older database with no `fork` line.
    - A late row that breaks the completeness invariant.
    - A stalled sealer, as a warning.
  - Verify: `IT features/auditChain scripts`,
    `pnpm exec vitest run apps/web/features/auditChain tests/docs/packaging.test.ts`

- [x] 14. `remit:audit adopt` and `rotate-key [--lost]` (A38)
  - Do:
    - `adopt` records a new epoch after verify passes.
    - `rotate-key` makes the old key sign a checkpoint that endorses the new `key_id`.
    - `rotate-key --lost` creates an unendorsed key, writes an audited `host_cli` row and a signed
      `key_reset` anchor line.
    - Verify reports an unendorsed key change as a warning, never as tampering.
  - Done when: integration tests cover an endorsed rotation (verified), a lost-key reset (warning),
    a key change with no `key_reset` line (tampering), and adopt after a simulated cluster move.
  - Verify: `IT features/auditChain scripts`

- [x] 15. Anchor checkpoints in backups and check them on restore (A39)
  - Do:
    - Archive format 3: the manifest carries the checkpoint and the public key. Restore keeps
      reading format 2 and reports it as unanchored.
    - `remit:backup` and the backup job take a checkpoint before `pg_dump`.
    - Restore follows design "Restore ordering": signature check, the sealer's advisory lock, chain
      verification with `--accept-unverified-audit` (itself audited), the new epoch seal, the signed
      `fork` line, and the superseded and restored checkpoints in `instance.restore.completed`.
    - Update `apps/web/scripts/core/archive/README.md`.
  - Done when: an integration test restores an archive taken before newer checkpoints and proves all
    of the following.
    - The anchor log is unchanged apart from one appended `fork` line.
    - Verify then reports the restore as explained.
    - A tampered archive database aborts the restore unless the override is given.
    - The sealer cannot run during the restore.
  - Verify: `IT scripts/core/restore scripts/core/backup features/auditChain` and
    `pnpm exec vitest run apps/web/scripts/core`

- [x] 16. Deployment: the key only in the worker (A37)
  - Do:
    - `docker-compose.yml` per design "Container placement".
    - The installer (`scripts/host/install.sh`) generates the key file outside the data directory,
      owned by the image's `nextjs` uid.
    - An existing instance upgrading to this release gets its key file before the new Compose file
      is used (A43): the host upgrade path (`scripts/host/upgrade.sh`) creates it when missing,
      before `docker compose up -d`, and `docs/operations/UPGRADE.md` says so. State in the runbook
      what `docker compose up` does when the secret file is missing, and test it.
    - Signing commands in `docs/operations/{BACKUP,RESTORE,INSTALL,UPGRADE}.md`,
      `apps/web/scripts/README.md` and `.github/workflows/install.yml` run as
      `docker compose exec -w /app worker pnpm remit:<cmd>`.
    - A signing command in a container with no key refuses and names that command.
    - Record the development known limit in the `audit-trail` spec.
  - Done when: `tests/docs/packaging.test.ts` asserts that only `worker` has the secret and the
    `REMIT_AUDIT_SIGNING_KEY_FILE` entry, that `app` mounts `data/audit` read-only, that every
    runbook line running a signing command targets `worker`, and that the upgrade path creates the
    key (A43). A test shows what `docker compose up` does when the secret file is missing.
  - Verify: `pnpm exec vitest run tests/docs` and `docker compose config --quiet`

- [x] 17. Rules and architecture
  - Do:
    - `.agents/rules/database.md`: list the seal, checkpoint and key tables as insert-only.
    - `.agents/rules/security.md` and `.agents/rules/actions.md`: one writer, ids only, actor types
      in place of `actorUserId`, and the signing key's placement.
    - `docs/architecture/ARCHITECTURE.md`: the audit section (inline write, sealer, checkpoints,
      anchors, verify).
    - Complete the `audit-trail` spec's How it works, Decisions (GAP-10 settled per proposal
      section 11) and Known limits.
  - Done when: the rules tests are green, and each statement names the file that implements it.
  - Verify: `pnpm exec vitest run tests/docs`, `pnpm exec prettier --check .agents docs openspec`,
    and
    `git grep -nP "actorUserId|writeAudit\b|\baudit_log\b" -- .agents docs/architecture openspec/specs`
    printing nothing

- [x] 18. Pin the watermark's preconditions (A50)
  - Do: add a test that fails when the `audit_logs` identity's sequence cache is not 1. The
    statement-level xid trigger is already pinned by the probe in
    `apps/web/lib/audit/__tests__/contractMigration.integration.test.ts`; confirm it fails without
    the trigger.
  - Done when: the test fails with a cache above 1 and passes on the migrated schema.
  - Verify: `IT lib/audit features/auditChain`

- [x] 19. Move the anchor directory out of the data directory (A52, closes GAP-131)
  - Do: the anchor log lives in its own host directory, `REMIT_AUDIT_DIR` (default `./audit` beside
    `data`), created by `install.sh` and `upgrade.sh` and owned by uid 1001, mounted read-write into
    `worker` and read-only into `app` at the path the code reads. Update the packaging test, the
    operations and deploy docs (including `docs/deploy/coolify-and-dokploy.md`), GAP-130's wording
    and the audit specs, and remove the GAP-131 row.
  - Done when: no container mounts the anchor directory through the data directory, the packaging
    test asserts both mounts and the host scripts' creation, and the anchor log tests pass at the
    new path.
  - Verify: `pnpm exec vitest run tests/docs scripts/host apps/web/lib/auditChain`,
    `IT features/auditChain scripts`, and `docker compose config --quiet`

- [x] 20. Register the Redis counters gap and the upgrade notes (A53, A54)
  - Do: a `backlog.md` gap owned by `job-queues` for the Redis counters
    `remit:metrics:scheduled_jobs`, `remit:metrics:audit_write_failures` and
    `remit:metrics:audit_sealer`; `CHANGELOG.md` Unreleased upgrade notes per A54.
  - Done when: the gap row exists and the Unreleased section names every item of A54.
  - Verify: `pnpm exec vitest run tests/docs`

- [x] 21. State the test file naming the repository uses
  - Do: correct `.agents/rules/testing.md` to the naming the repository actually uses, in its own
    commit.
  - Done when: the rule's naming matches the test files it governs.
  - Verify: `pnpm exec vitest run tests/docs`

- [x] 22. Close the goal-backward review findings
  - Do:
    - Add `apps/web/features/auditChain/__tests__/watermarkPreconditions.integration.test.ts` to the
      single-writer allowlist with its reason, so `pnpm test` is green.
    - In `0015_reshape_audit_logs.sql`, rewrite a numeric `{policy,percentage}` of legacy
      `invoice.late_fee.applied` rows to decimal text, so every copied row encodes under v1; add a
      contract migration case asserting that every copied row encodes under v1.
    - Give every Known limit in the audit specs a `GAP-<n>` in `backlog.md` with one owner: those
      the approved proposal states as limits are `accepted` (development key path, section 12; a
      chain that cannot prove honest writers, section 10; a self-signed `key_reset`, A38); the
      best-effort entry lost on a failed insert is owned by `command-layer-outbox` (Q2); the rest
      are owned by `owner`.
    - Record in `audit-actors` the decision that a per-token rate-limit trip names the `api_token`
      actor, with the rejected alternative.
    - Number the `audit-verification` Decisions in order.
  - Done when: `pnpm test` is green, the contract migration test fails if a copied row does not
    encode under v1, and every Known limit cites a registered gap.
  - Verify: `pnpm test`, `IT lib/audit features/auditChain`, `pnpm exec vitest run tests/docs`
