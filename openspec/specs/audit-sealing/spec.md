# Audit sealing

The worker seals the audit log into a hash chain within seconds of each entry's commit, so an
operator or an auditor can later prove that no sealed entry was edited, removed or slipped in. Each
entry is sealed exactly once, in `seq` order within a seal, and the sealer stops and says so rather
than guess when it meets what it cannot seal past.

## Status

draft

## Requirements

### Requirement: Committed audit entries are sealed within seconds, in seq order

The system SHALL run a sealing pass every five seconds that seals, in `seq` order, the audit entries
committed by every transaction below the pass's horizon, the snapshot's oldest running transaction
id, in seals of at most 5,000 entries. Each seal SHALL record its number, epoch, horizon, first and
last `seq`, entry count, the digest of its entries' hashes, its time and the chain hash over the
previous seal's; the first seal SHALL record the random nonce whose hash starts the chain. An entry
whose transaction is still open, or that is younger than one still open, SHALL be sealed by a later
seal, even below the `seq` of entries already sealed.

#### Scenario: Entries are committed in order

- WHEN twelve entries are committed and a pass runs with batches of five
- THEN three seals hold `seq` 1 to 5, 6 to 10 and 11 to 12, and every row hash, digest and chain
  hash recomputes from the stored rows

#### Scenario: A younger transaction holds a lower seq open

- WHEN an older transaction commits `seq` 2 to 4 while a younger one still holds `seq` 1
- THEN the first pass seals 2 to 4, and the pass after the younger one commits seals `seq` 1 in the
  next seal

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts` `apps/web/features/auditChain/services/__tests__/seal.test.ts`

### Requirement: An audit entry is sealed at most once

The system SHALL hold one sealed-row record per `seq`, refused by its primary key otherwise, and
SHALL let only one sealing pass build on the chain at a time.

#### Scenario: Two passes run at once

- WHEN two sealing passes start together over forty unsealed entries
- THEN every entry is sealed exactly once, and a second sealed-row record for a sealed `seq` is
  refused

Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts`

### Requirement: A pass reads only above the contiguous watermark

The system SHALL store on each seal a watermark at or below which every entry that will ever exist
is sealed, and a pass SHALL read entries only above it, by an index range on `seq`, never by
scanning the whole log, while still finding an entry committed late below `seq`s already sealed.

#### Scenario: Nothing new on a large log

- WHEN 100,000 entries are sealed and a pass finds nothing new
- THEN its query is an index range on `audit_logs` above the watermark with no sequential scan, and
  the entry a younger transaction held open below them was sealed once it committed

Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts`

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

### Requirement: Seals cannot be rewritten

The system SHALL refuse UPDATE, DELETE and TRUNCATE on `audit_seals` and `audit_sealed_rows`.

#### Scenario: A statement tries to rewrite a seal

- WHEN an UPDATE, a DELETE or a TRUNCATE reaches either seal table
- THEN the statement fails and every seal is unchanged

Enforced by: `apps/web/features/auditChain/__tests__/sealer.integration.test.ts`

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
inside the transaction and, once the transaction has committed, records it with
`recordAuditSealerStatus` (`apps/web/lib/audit/sealerStatus.ts`), which
`apps/web/lib/metrics/collectMetrics.ts` reads. A busy pass records nothing. The lag grows at scrape
time only from an entry the last pass left unsealed, so a worker that stops after a pass that left
none reports a lag of 0; `remit_scheduled_job_last_success_timestamp_seconds` for `audit.seal.sweep`
shows it stopped (`docs/operations/METRICS.md`, "What to alert on").

`apps/web/database/schema/auditSeals.ts` declares the two tables. `0020_guard_audit_seals.sql` holds
their guards, and `0021_hold_audit_log_transaction_id.sql` the statement trigger the watermark
relies on.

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

## Known limits

- GAP-128: on pg-boss the sweep's finished jobs are kept for an age only, not removed on completion
  and failure as BullMQ's template does (owner: see `openspec/backlog.md`)
