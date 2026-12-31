# Audit sealing

The worker seals the audit log into a hash chain within seconds of each entry's commit, so an
operator or an auditor can later prove that no sealed entry was edited, removed or slipped in. Each
entry is sealed exactly once, in `seq` order within a seal, and the sealer stops and says so rather
than guess past what it cannot seal. The worker signs the chain's head into checkpoints with a key
the web server never holds, and anchors each in a log outside the database.

## Status

verified

## Requirements

### Requirement: Committed audit entries are sealed within seconds, in seq order

The system SHALL run a sealing pass every five seconds that seals, in `seq` order, the audit entries
committed by every transaction below the pass's horizon, the snapshot's oldest running transaction
id, in seals of at most 5,000 entries. Each seal SHALL record its number, epoch, horizon, first and
last `seq`, entry count, the digest of its entries' hashes, its time and the chain hash over the
previous seal's; the first seal SHALL record the random nonce whose hash starts the chain. A pass's
last seal SHALL record whether the pass caught up, sealing every entry below its horizon, which a
pass stopped by its time budget or by an entry it cannot encode did not. An entry whose transaction
is still open, or that is younger than one still open, SHALL be sealed by a later seal, even below
the `seq` of entries already sealed.

#### Scenario: Entries are committed in order

- WHEN twelve entries are committed and a pass runs with batches of five
- THEN three seals hold `seq` 1 to 5, 6 to 10 and 11 to 12, only the last records that the pass
  caught up, and every row hash, digest and chain hash recomputes from the stored rows

#### Scenario: A younger transaction holds a lower seq open

- WHEN an older transaction commits `seq` 2 to 4 while a younger one still holds `seq` 1
- THEN the first pass seals 2 to 4, and once the younger one commits the next seal holds `seq` 1

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts` `apps/web/features/auditChain/services/__tests__/seal.test.ts`

### Requirement: An audit entry is sealed at most once

The system SHALL hold one sealed-row record per `seq`, refused by its primary key otherwise, and
SHALL let only one sealing pass build on the chain at a time.

#### Scenario: Two passes run at once

- WHEN two sealing passes start together over forty unsealed entries
- THEN every entry is sealed exactly once, and a second sealed-row record for its `seq` is refused

Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts`

### Requirement: A pass reads only above the contiguous watermark

The system SHALL store on each seal a watermark at or below which every entry that will ever exist
is sealed, and a pass SHALL read entries only above it, by an index range on `seq`, never by
scanning the whole log, while still finding an entry committed late below `seq`s already sealed.

#### Scenario: Nothing new on a large log

- WHEN 100,000 entries are sealed and a pass finds nothing new
- THEN its query is an index range on `audit_logs` above the watermark with no sequential scan, and
  the entry a younger transaction held open below them was sealed once it committed

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts` `apps/web/features/auditChain/__tests__/watermarkPreconditions.integration.test.ts`

### Requirement: The sealer stops rather than guess

The system SHALL stop a pass, log an error and report the sealer as stalled when the horizon is
below the current epoch's last seal, and when an entry cannot be encoded, after sealing the entries
before it; the error SHALL name the entry's `seq` and never its value. A stalled sealer SHALL not
seal past that point on later passes.

#### Scenario: The database moved to a cluster with lower transaction ids

- WHEN the current epoch's last seal records a horizon above the pass's
- THEN the pass seals nothing and reports the sealer stalled

#### Scenario: An entry was written around the writer

- WHEN an entry's metadata spells a number non-canonically
- THEN the entries before it are sealed, it and every later entry stay unsealed, and the sealer is
  reported stalled

Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts`

### Requirement: The chain's head is signed into a checkpoint on a schedule

After each sealing pass the system SHALL take a checkpoint of the chain's head when a seal exists
that no checkpoint covers and either no checkpoint exists, 15 minutes have passed since the last
one, or 5,000 rows have been sealed since it. A checkpoint SHALL sign, with Ed25519, the canonical
body naming the chain's genesis hash, the head seal's epoch, number, last `seq` and chain hash, the
count of every row sealed up to it, its time in microseconds and the key id, the SHA-256 of the
public key. The system SHALL store each checkpoint and the public key that verifies it, so verifying
needs no secret, SHALL verify a signature only under the key the body names, and SHALL take none
while another holder has the sealer's lock.

#### Scenario: The first seal

- WHEN the first seal is written
- THEN a checkpoint of it is stored and verifies with the stored public key

#### Scenario: Rows keep arriving

- WHEN 4,999 rows are sealed after a checkpoint, and then one more
- THEN no checkpoint is taken after the 4,999th, and one is taken after the 5,000th

#### Scenario: Nothing new

- WHEN no seal has been written since the last checkpoint, however long ago it was taken
- THEN no checkpoint is taken

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/__tests__/checkpoint.integration.test.ts` `apps/web/features/auditChain/services/__tests__/checkpoint.test.ts`

### Requirement: Every checkpoint is anchored in an append-only log outside the database

The system SHALL append each checkpoint, once it has committed, as one line of
`<REMIT_AUDIT_DIR>/anchors.jsonl` that carries its body, public key and signature and the SHA-256 of
the line before it, and SHALL sync the line to disk, in `checkpoint_no` order. The log SHALL only
grow. A log whose last line is incomplete SHALL be refused rather than appended to. A checkpoint
whose line cannot be written SHALL stay stored and the job SHALL fail.

#### Scenario: Checkpoints are anchored in turn

- WHEN two checkpoints are taken
- THEN the log holds the first line unchanged and a second line naming the first line's hash

#### Scenario: Two writers take checkpoints at once

- WHEN one writer's checkpoint has committed and its line is not yet written
- THEN no other writer commits a newer checkpoint, and the lines follow `checkpoint_no`

#### Scenario: The log cannot be written

- WHEN the anchor directory cannot be created
- THEN the checkpoint is stored and the job fails

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/auditChain/__tests__/anchorLog.test.ts` `apps/web/features/auditChain/__tests__/checkpoint.integration.test.ts`

### Requirement: The signing key reaches only the worker and the signing commands

The system SHALL read the base64 32-byte Ed25519 seed from the file `REMIT_AUDIT_SIGNING_KEY_FILE`
names; the web environment schema SHALL declare neither. The worker SHALL refuse to start without a
readable key, naming the variable and the command that makes one. Only the sealer's job, the
auditChain server door and the commands SHALL import the key loader; only `rotate-key` SHALL replace
a key file. In Compose only `worker` SHALL get the key (a file secret), a keyless signing command
SHALL name the worker command, and the anchor directory `REMIT_AUDIT_DIR`, outside `REMIT_DATA_DIR`,
SHALL be mounted whole, writable in `worker` and read-only in `app`. Before the stack starts, the
installer and the upgrade SHALL create a missing key file and anchor directory where Compose
resolves them, give them and the log to the image's user, and refuse paths that cannot hold them.

#### Scenario: The worker starts without a key

- WHEN `REMIT_AUDIT_SIGNING_KEY_FILE` names no readable key
- THEN the worker's feature modules fail to load, naming the variable and the command

#### Scenario: An upgrade repairs the key file

- WHEN `scripts/host/upgrade.sh` has pulled the images and is about to run `docker compose up -d`
- THEN it creates a missing key, a base64 seed, or gives an existing one back to the image's user

#### Scenario: A host path cannot hold the key or the anchor log

- WHEN a key or anchor path is a link or the wrong file type, or the key, data and anchor paths nest
- THEN the host scripts stop, naming it, and keep no new key; their root container checks the log

#### Scenario: The web server reaches for the key

- WHEN a file under `apps/web/app` imports `lib/auditChain/signingKey.ts`, or
  `apps/web/lib/config/envSchema.ts` declares `REMIT_AUDIT_SIGNING_KEY` or its `_FILE` variable
- THEN lint fails, or the schema's test does

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/auditChain/__tests__/signingKey.test.ts` `apps/web/lib/auditChain/__tests__/signingKeyBoundary.test.ts` `apps/web/lib/config/__tests__/envSchema.test.ts` `apps/worker/core/__tests__/signingKeyRefusal.integration.test.ts` `tests/docs/packaging.test.ts` `tests/docs/composeMissingSigningKey.test.ts` `scripts/host/__tests__/upgrade.test.ts` `scripts/host/__tests__/createAuditSigningKey.test.ts`

### Requirement: Seals cannot be rewritten

The system SHALL refuse UPDATE, DELETE and TRUNCATE on `audit_seals`, `audit_sealed_rows`,
`evidence_checkpoints` and `audit_signing_keys`.

#### Scenario: A statement tries to rewrite a seal

- WHEN an UPDATE, a DELETE or a TRUNCATE reaches a seal, checkpoint or key table
- THEN the statement fails and every row is unchanged

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts` `apps/web/features/auditChain/__tests__/checkpoint.integration.test.ts`

### Requirement: The sealer's state is observable

The system SHALL expose on `/api/metrics`, from the sealer's last committed pass, the number of
entries it left unsealed, the age of the oldest of them at scrape time (0 when it left none), and
whether it stalled.

#### Scenario: Entries wait behind a long transaction

- WHEN an older transaction stays open while younger ones commit entries
- THEN the pass leaves them unsealed and the metrics report their count and age

#### Scenario: A pass's commit fails

- WHEN a pass inserts its seals and its commit then fails
- THEN no seal is stored and the metrics still report the previous pass

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts` `apps/web/lib/metrics/__tests__/handleMetricsRequest.test.ts`

## How it works

`audit.seal.sweep` (`apps/web/lib/jobs/schedules.ts`, one attempt, removed on completion and on
failure) runs `runAuditSealingPass` (`apps/web/features/auditChain/systemWrites.ts`), registered by
`apps/web/features/auditChain/jobs.ts`. A pass reads the `seq` sequence's last value, then opens a
REPEATABLE READ transaction whose first statement takes the advisory lock, the snapshot's horizon
and the pass's own transaction id. It returns when the lock is busy or when, read outside its
snapshot, a newer seal has committed. It then selects batches above the watermark, hashes them
(`hashSealBatch` in `apps/web/features/auditChain/services/seal.ts`, over `chain.ts` and
`encoding.ts`), and inserts the sealed-row records and the seal, for at most four seconds. The
watermark moves with `chooseWatermarkBound` and `advanceWatermark`. It counts what it left unsealed
inside the transaction and, once it has committed, records it with `recordAuditSealerStatus`
(`apps/web/lib/audit/sealerStatus.ts`), which `apps/web/lib/metrics/collectMetrics.ts` reads. A busy
pass records nothing. The lag grows at scrape time only from an entry the last pass left unsealed,
so a worker that stops after a pass that left none reports a lag of 0;
`remit_scheduled_job_last_success_timestamp_seconds` for `audit.seal.sweep` shows it stopped
(`docs/operations/METRICS.md`, "What to alert on"). `auditSeals.ts` in `apps/web/database/schema/`
declares the two tables, `0020_guard_audit_seals.sql` their guards and
`0021_hold_audit_log_transaction_id.sql` the statement trigger the watermark relies on.

After the pass, the handler calls `takeDueAuditCheckpoint`
(`apps/web/features/auditChain/checkpointWrites.ts`) with the key `jobs.ts` loaded through
`loadAuditSigningKey` (`apps/web/lib/auditChain/signingKey.ts`). Holding the anchor log's advisory
lock on a reserved connection, it opens a READ COMMITTED transaction there (`onReservedConnection`
in `apps/web/database/index.ts`), takes the sealer's lock (`chainTransaction.ts`), decides with
`isCheckpointDue`, signs with `signCheckpoint`
(`apps/web/features/auditChain/services/checkpoint.ts`), inserts the key and the checkpoint,
commits, appends the line through `appendAnchorLine` (`apps/web/lib/auditChain/anchorLog.ts`) and
releases the lock. `verifyCheckpointSignature` checks a checkpoint against the key it names.
`evidenceCheckpoints.ts` in `apps/web/database/schema/` declares the two tables and
`0023_guard_evidence_checkpoints.sql` their guards. `signingKeyBoundary` (`eslint.config.mjs`)
fences the key loader. `apps/web/scripts/generate-audit-signing-key.ts` writes a key file, and
`scripts/host/_create-audit-signing-key.sh` the one Compose mounts and creates the anchor directory.

## Decisions

### D1: The watermark is cashed from the sequence and the pass's own transaction id

A low `seq` can belong to a transaction still open, so the watermark cannot be the highest sealed
`seq`. Each pass reads the sequence's last value L before its snapshot and takes its own transaction
id X after it, and stores both on the seal it writes. The statement trigger makes every transaction
hold its id before it takes a `seq`, and the identity has CACHE 1, so every transaction that took a
`seq` up to L holds an id below X. A pass whose horizon is at or above X therefore knows every one
of them had ended before its snapshot, which sees what they committed; the watermark then moves to
L, short of the first entry up to L still unsealed. The pass cashes the last seal's L and its own,
which in an idle database it can at once, so a pass with nothing new reads an empty range. Rejected:
the snapshot's `xmax` as X, because Postgres sets it one past the latest completed transaction, so a
younger transaction still open sits at or above it, missing from the snapshot's in-progress list,
and the watermark would pass its `seq`; the highest sealed `seq`, which skips an entry still open.

### D2: A stall is reported on a metric, not thrown

A pass that meets a horizon below the last seal or an entry it cannot encode logs an error and sets
`remit_audit_sealer_stalled`, and returns. Rejected: throwing from the job, which would report the
same failure to the error receiver every five seconds until the operator acts.

### D3: One pass builds on the chain at a time

The lock is taken in the statement that takes the snapshot, so a pass that got it the instant
another committed can hold a snapshot from before that commit. Holding the lock, it reads the last
seal number outside its snapshot and returns if a newer one exists. The sealed-row primary key and
the seal number's key refuse a second seal whatever the lock does. Rejected: catching the key
violation as a busy pass, which would also hide a sealer that computes a wrong seal number.

### D4: A checkpoint is anchored after it commits

An anchor line outlives any rollback, so a line written before the commit could name a checkpoint
the database never kept. A crash between the commit and the append leaves a checkpoint with no line;
the next anchored one covers it, as its chain hash covers every earlier seal. Lines land in
`checkpoint_no` order: every writer holds the anchor session lock from before it numbers a
checkpoint until its line is synced. The sealer's lock is held only for the insert, so a slow sync
never holds up sealing. Rejected: appending inside the transaction, which could anchor a rolled-back
checkpoint; taking the anchor lock after the commit, which would let a later line land first;
re-anchoring missing lines from the database, which would let a rewritten database fill a lost log.

### D5: The key is a file only the worker reads, never an environment variable

The web process validates `lib/config/envSchema.ts` and reads the root `.env` in development, so the
key is a file whose path only the worker and the commands read, and that schema never declares it.
Only `remit:audit rotate-key` replaces it: a key swapped otherwise signs checkpoints no earlier key
endorsed. Rejected: deriving it from `REMIT_ENCRYPTION_KEY`, which a rotation would orphan and whose
leak would grant both decryption and forgery; the key in `.env`.

## Known limits

- GAP-128: on pg-boss the sweep's finished jobs are kept for an age, not removed as on BullMQ
- GAP-136: a checkpoint writer whose connection drops between its commit and its synced line loses
  its session's anchor lock, so the next checkpoint's line can land first (`checkpointWrites.ts`)
- GAP-191: the host scripts create a new key in place of a lost one without a warning
