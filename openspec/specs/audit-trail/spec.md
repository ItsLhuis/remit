# Audit trail

An operator, an accountant or an auditor reads the insert-only audit log to learn who did what. Each
entry written through the audit writer names the principal that acted, and its metadata carries ids,
counts, flags and closed values, never a detail that would have to be erased later from a row that
cannot change.

## Status

verified

## Requirements

### Requirement: An audit entry names the principal that acted

The system SHALL record, on every entry the audit writer builds, the actor's type and id, and, where
the actor acts for someone, the principal it acts on behalf of, as a pair that is set whole or not
at all. Only an `anonymous` actor SHALL have no id. A `user` actor SHALL carry its session's row id,
its role keys and, on a sign-in, the method that proved it; an API token SHALL act on behalf of the
user who created it; a job or an integration SHALL be named by the job or integration; a public link
SHALL be named by the row that holds its token, never by the token; a host command SHALL be named
`remit:<command>`.

#### Scenario: A signed-in user acts

- WHEN a `user` actor writes an entry
- THEN the entry carries `actor_type` `user`, the user id as `actor_id`, the session row id, the
  role keys and the sign-in method, and no on-behalf-of principal

#### Scenario: An API token acts

- WHEN an `api_token` actor writes an entry
- THEN `actor_id` is the token's id, the on-behalf-of principal is the `user` who created it, and
  `auth_method` is `api_token`

#### Scenario: An actor reaches past the types

- WHEN a writer passes a non-anonymous actor with no id, or with an empty actor or on-behalf-of id
- THEN the entry is refused before anything is inserted

Enforced by: `apps/web/lib/audit/__tests__/buildAuditRow.test.ts`
`apps/web/lib/audit/__tests__/writeAuditEntry.integration.test.ts`

### Requirement: Audit metadata carries ids and closed values only

The system SHALL type the metadata of every audit event in one catalog, and SHALL refuse, before any
insert, metadata that is not a plain object of strings, safe integers, booleans, null, and arrays
and plain objects of those. The refusal SHALL name where the value sits and never the value. A
filesystem path or archive location a host command records, such as a restore's archive or a key
rotation's backup, is a technical value the catalog carries, not typed text.

#### Scenario: A value that would not survive the round trip

- WHEN an entry's metadata holds a fraction, NaN, an infinity, an unsafe integer, a date, a map, a
  class instance, `undefined`, a bigint, a function or a symbol key
- THEN the writer throws and nothing is inserted

#### Scenario: A detail the catalog does not carry

- WHEN a writer passes an email, a name, a file name or typed text that the event's catalog entry
  does not declare
- THEN the code does not compile

Enforced by: `apps/web/lib/audit/__tests__/buildAuditRow.test.ts`
`apps/web/lib/audit/__tests__/writeAuditEntry.test.ts`

### Requirement: An amount in the metadata names its currency

An object in an entry's metadata that holds an amount SHALL hold beside it, as `currency`, the ISO
4217 code the amount is in: that of its record, and never the instance default when the record has
its own; that of the policy for a fixed late fee; and the one Stripe reported for a payment Remit
refused. An event that declares an amount with no `currency: string` beside it SHALL NOT compile.

#### Scenario: A record in another currency than the instance

- WHEN an invoice in JPY is created, paid or charged a late fee on an instance whose default is EUR
- THEN each entry holds the amount and `currency` `JPY`

#### Scenario: One form of an event leaves the currency out

- WHEN one member of an event's union, or an object nested in it, declares an amount alone
- THEN `pnpm typecheck` fails and names the event

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/audit/__tests__/events.test.ts` `apps/web/features/invoices/__tests__/mutations.currency.integration.test.ts` `apps/web/features/invoices/__tests__/lateFees.integration.test.ts` `apps/web/features/invoices/__tests__/lateFeeAdjustment.integration.test.ts` `apps/web/features/payments/__tests__/mutations.integration.test.ts` `apps/web/features/payments/__tests__/stripeWebhook.integration.test.ts` `apps/web/features/payments/__tests__/stripeCheckout.integration.test.ts` `apps/web/features/proposals/__tests__/mutations.auditCurrency.integration.test.ts` `apps/web/features/creditNotes/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `apps/web/features/expenses/__tests__/mutations.amounts.integration.test.ts`

### Requirement: An audit entry fails with the transaction it belongs to

The system SHALL insert an entry through the transaction it is given, so the entry and the business
write commit together or not at all, and SHALL throw when the insert fails. The best-effort writer
SHALL instead log the failure and count it on `remit_audit_write_failures_total`.

#### Scenario: The business write rolls back

- WHEN the transaction an entry was written in rolls back
- THEN the entry is gone with it

#### Scenario: A best-effort insert fails

- WHEN the insert of a best-effort entry fails
- THEN the caller continues, the failure is logged, and the counter that `/api/metrics` exposes goes
  up by one

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/audit/__tests__/writeAuditEntry.integration.test.ts` `apps/web/lib/audit/__tests__/writeAuditEntry.test.ts` `apps/web/lib/metrics/__tests__/handleMetricsRequest.test.ts`

### Requirement: The audit log is ordered and cannot be rewritten

The system SHALL number every entry with an increasing `seq`, SHALL stamp each entry's `tx_id` and
`created_at` itself whatever the writer supplied, and SHALL refuse UPDATE, DELETE and TRUNCATE on
`audit_logs`. An entry SHALL name its actor, on-behalf-of principal and target by id only, with no
foreign key, so the row outlives what it names.

#### Scenario: A writer supplies its own transaction id and time

- WHEN an insert into `audit_logs` carries a `tx_id` and a `created_at`
- THEN the row holds the inserting transaction's id and its start time instead

#### Scenario: A statement tries to rewrite the log

- WHEN an UPDATE, a DELETE or a TRUNCATE reaches `audit_logs`
- THEN the statement fails and every entry is unchanged

#### Scenario: A user an entry names is deleted

- WHEN a user that entries name as their actor is deleted
- THEN the deletion succeeds and the entries keep the user's id

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/audit/__tests__/contractMigration.integration.test.ts` `apps/web/lib/audit/__tests__/auditLogsInsertOnly.integration.test.ts`

### Requirement: Only the audit writer inserts audit rows

The system SHALL insert into `audit_logs` only through `apps/web/lib/audit`, so every row passes the
same principal and metadata checks.

#### Scenario: Another file inserts an audit row

- WHEN a source file outside `apps/web/lib/audit` inserts into `audit_logs`, through Drizzle or raw
  SQL
- THEN the single-writer test fails and names the file

Enforced by: `apps/web/lib/audit/__tests__/singleWriter.test.ts`

### Requirement: Entries written before the principal shape are mapped once

The system SHALL have copied every entry written before the principal shape into it in the history
order of their time and id, under the migration's own transaction id, naming as its actor the user
it recorded, the host command or the scheduled backup that wrote it, `anonymous` for a sign-in event
with no actor, the document of a public link's entry, or else the `system` actor `legacy` with the
auth method `none`. An entry SHALL count as a host command's or the scheduled backup's only when its
user agent and event are a pair that command or the backup wrote and it records no address. The copy
SHALL remove the metadata keys that named a person or carried typed text, SHALL store a late fee's
percentage held as a JSON number as the decimal text the current writer stores, so that every copied
entry can be sealed, and SHALL be recorded as one `audit.log.reshaped` entry with the number of rows
copied and the keys removed.

#### Scenario: An instance upgrades with a history of entries

- WHEN the migration runs over entries written by the earlier writers
- THEN each keeps its time, takes a `seq` in history order and its mapped actor, carries no email,
  name, file name, termination reason, expense search term or expense category, and encodes for
  sealing

#### Scenario: A request claimed a host command's user agent

- WHEN an entry a request wrote carries a host command's user agent, such as a failed sign-in sent
  with `cli/restore`, with or without an address
- THEN it is mapped by its other fields, here as `anonymous`, never as the host command

#### Scenario: The rewrite is on the record

- WHEN the migration has copied the entries
- THEN one `audit.log.reshaped` entry follows them, written by the migration as a `system` actor

Enforced by: `apps/web/lib/audit/__tests__/contractMigration.integration.test.ts`

### Requirement: An audit row keeps the hash of the encoding it was sealed under

The system SHALL hash an audit row with SHA-256 over a versioned encoding that type-tags and
length-prefixes every field, writes times as integer microseconds, `seq` and `tx_id` as decimal
strings and metadata as RFC 8785 JCS, so that SQL NULL, an empty string, an empty array and JSON
`null` hash apart, and a version hashes only its own columns. Every `audit_logs` column SHALL be
encoded by the current version or listed as excluded. A metadata number whose stored text is not the
canonical spelling of a safe integer SHALL be refused, so `1.0` cannot hash as `1`.

#### Scenario: A null field becomes empty

- WHEN a row's null text, roles or metadata becomes an empty string, an empty array, `{}` or `null`
- THEN the row's hash changes

#### Scenario: The table gains a column

- WHEN a row read from `audit_logs` carries a column v1 does not list
- THEN its v1 hash is unchanged, and the coverage test fails until a version encodes the column or
  lists it as excluded

<!-- prettier-ignore -->
Enforced by: `apps/web/features/auditChain/services/__tests__/encoding.test.ts` `apps/web/features/auditChain/services/__tests__/chain.test.ts` `apps/web/features/auditChain/__tests__/encodingCoverage.test.ts`

## How it works

The trail is six capabilities: this one, `audit-actors` (who each writing path names),
`authentication-audit` (the sign-in entries), `audit-sealing` (the sealer, its checkpoints, anchors
and key), `audit-verification` (`remit:audit verify`) and `audit-chain-operations` (key rotation,
adoption, backup, restore and the streams). `docs/architecture/ARCHITECTURE.md` ("Audit trail") maps
them.

`buildAuditRow` (`apps/web/lib/audit/row.ts`) builds every row: it maps the actor union
(`apps/web/lib/audit/actor.ts`) to the principal columns, checks the principal, and validates the
metadata with `parseAuditMetadata` (`apps/web/lib/audit/metadata.ts`) against the catalog
`AuditEventMap` (`apps/web/lib/audit/events.ts`). `writeAuditEntry`
(`apps/web/lib/audit/writeAuditEntry.ts`) inserts it through the transaction or database it is
given; `writeAuditEntryBestEffort` logs a failure and increments a Redis counter
(`apps/web/lib/audit/writeFailures.ts`) that `apps/web/lib/metrics/collectMetrics.ts` reads.
`writeRateLimitTripAudit` (`apps/web/lib/audit/index.ts`) windows rate-limit trips with
`countRateLimitTrip` (`apps/web/lib/rateLimit/tripCounter.ts`).

The `remit:*` commands load the database only after their environment, so they build rows with
`buildAuditRow` rather than import the writer: `writeOperationalAudit`
(`apps/web/scripts/core/audit/operationalAudit.ts`) inserts them through `insertAuditRowWithDrizzle`
(`apps/web/lib/audit/drizzleInsert.ts`), which takes the executor and table as arguments, and key
rotation, holding only a postgres.js client, through `insertAuditRowWithPostgres`
(`apps/web/lib/audit/postgresInsert.ts`), as the signing key changes in
`apps/web/features/auditChain/checkpointWrites.ts` do on the connection that holds the anchor lock.

`apps/web/database/schema/auditLogs.ts` declares the table, its indexes and the two principal
checks. `apps/web/drizzle/migrations/0001_insert_only_guards.sql` holds the UPDATE, DELETE and
TRUNCATE guards, `0015_reshape_audit_logs.sql` rebuilt the table from the earlier shape and
re-created them on it, and `0018_stamp_audit_log_inserts.sql` holds the `audit_logs_stamp_insert`
trigger.

`apps/web/features/auditChain/services/` holds the pure hashing, pinned by fixed vectors:
`encoding.ts` encodes a row by version and serializes JSON under JCS; `chain.ts` derives row hashes,
a seal's `rows_digest` and `chain_hash`, and the genesis hash from a 32-byte nonce; `checkpoint.ts`
canonicalizes the checkpoint body, frames what a key signs, signs and verifies a checkpoint, decides
when one is due, and builds and checks the hash-linked anchor-log lines.

## Decisions

### D1: The metadata is validated at write, not only typed

The rows are to be hashed under a canonical JSON encoding that must reproduce what jsonb stored. A
float can round differently on the two sides, an unsafe integer loses digits, and a date or
`undefined` becomes something else, or nothing, on the way in. Types alone do not cover a script, a
cast or a value read from the database. Rejected: coercing such values, which would store something
other than what the writer passed.

### D2: The failure counter is taken through the rate limiter's Redis client

A best-effort write sits on the sign-in path, and the job queue's client waits out a Redis outage.
The rate limiter's client gives up within half a second, so a sign-in never hangs on the count.
Rejected: a counter in process memory, which the scrape cannot see for a failure in the worker.

### D3: The table was rebuilt by copy and swap, never by lifting its guards

The earlier rows needed a `seq`, a principal and scrubbed metadata, which in place is an UPDATE the
guard refuses. The migration locks the table against inserts, copies every row into a table made
`LIKE` the old one, drops the old one (DDL fires no row or TRUNCATE trigger), renames the copy to
the old names and only then re-creates the guards; the stamping trigger follows in its own
migration, so the copies keep their times. It ran before any row was sealed, the one point where
rows could still change. The squash drops the copy and keeps the trigger, which reads only the final
columns. The generated migrations after it drop the old columns and only then make `seq` the key,
because in one migration drizzle-kit adds the new key first, which Postgres refuses. Rejected:
`DISABLE TRIGGER` or `session_replication_role`, which switch off the guarantee the table exists
for; dropping and recreating the table in one generated migration, which drizzle-kit does only
through an interactive rename prompt.

### D4: A seal's chain hash covers its evidence, not the sealer's bookkeeping

`chain_hash` covers the previous chain hash and the seal's number, epoch, horizon, first and last
`seq`, row count, `rows_digest` and time. The contiguous watermark and the candidate it moves by
(`openspec/specs/audit-sealing/spec.md`, D1) only spare a pass from re-reading sealed rows, and
verification decides what is sealed from the per-row seal records, so hashing them would tie the
chain format to a sealer optimization and protect nothing verification reads. Nor does it cover
`caught_up`, which verification reads only to bound which entries a later seal may hold
(`openspec/specs/audit-verification/spec.md`, D1): rewriting it takes the same access around the
guards as slipping in the late entry it would hide, which can as well carry a current transaction id
that no bound catches.

### D5: An amount is recognised by its key, at compile time

A key that ends in `cents` or `amount`, in any case, is an amount (`RequireCurrency` in
`apps/web/lib/audit/events.ts`). The type cannot see an amount under another name, nor inside a
record open to any key, such as the arguments of `mcp.tool.called`. Rejected: a list of the events
that hold an amount, which a new event could miss; a check at write, which could undo a write.

## Known limits

- GAP-202: an entry compiles with a key its event does not declare, an amount included, when the key
  comes from a spread or another form of the event declares it (`apps/web/lib/audit/row.ts`)
- GAP-134: an entry written best-effort, by a write that has no transaction to join, is lost when
  its insert fails; the log line and `remit_audit_write_failures_total` are what show it
  (`apps/web/lib/audit/writeAuditEntry.ts`)
- GAP-135: the chain proves that what was sealed is unchanged, not that its writers were honest:
  someone who holds the signing key and can write the database around its guards can rewrite every
  entry after the last checkpoint that left the host and sign checkpoints over it. Only an anchor
  kept off the host, today a backup archive passed to `remit:audit verify --anchor`, shows it
  (`openspec/specs/audit-verification/spec.md`)
