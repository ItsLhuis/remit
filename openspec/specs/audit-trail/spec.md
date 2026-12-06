# Audit trail

An operator, an accountant or an auditor reads the insert-only audit log to learn who did what. Each
entry written through the audit writer names the principal that acted, and its metadata carries ids,
counts, flags and closed values, never a detail that would have to be erased later from a row that
cannot change.

## Status

draft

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
- THEN the entry carries `actor_type` `user`, the user id as `actor_id` and in `actor_user_id`, the
  session row id, the role keys and the sign-in method, and no on-behalf-of principal

#### Scenario: An API token acts

- WHEN an `api_token` actor writes an entry
- THEN `actor_id` is the token's id, the on-behalf-of principal is the `user` who created it, and
  `auth_method` is `api_token`

#### Scenario: A job acts for the user who requested it

- WHEN a `system` actor whose job names a requester writes an entry
- THEN `actor_id` is the job name and the on-behalf-of principal is that `user`; with no requester,
  neither on-behalf-of column is set

#### Scenario: An actor reaches past the types

- WHEN a writer passes a non-anonymous actor with no id, or with an empty actor or on-behalf-of id
- THEN the entry is refused before anything is inserted

Enforced by: `apps/web/lib/audit/__tests__/buildAuditRow.test.ts`
`apps/web/lib/audit/__tests__/writeAuditEntry.integration.test.ts`

### Requirement: A rate-limit trip names the caller it refused

The system SHALL write `auth.rate_limit.tripped` once per limit window, through the best-effort
writer, as an `anonymous` actor, except where the refusing limit is keyed on an API token that has
already authenticated, which SHALL be the `api_token` actor acting for its creator. The entry SHALL
carry the route or path and the number of refusals the previous window suppressed, and never the
token.

#### Scenario: A flood from one address

- WHEN one address is refused many times inside one window
- THEN one entry is written as `anonymous`, and the next window's entry counts the refusals the
  first one suppressed

#### Scenario: A token exceeds its own limit

- WHEN an authenticated token is refused by the per-token limit
- THEN the entry names the token as an `api_token` actor on behalf of the user who created it

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/audit/__tests__/rateLimitTrip.integration.test.ts` `apps/web/features/mcp/__tests__/mcpServer.integration.test.ts`

### Requirement: Audit metadata carries ids and closed values only

The system SHALL type the metadata of every audit event in one catalog, and SHALL refuse, before any
insert, metadata that is not a plain object of strings, safe integers, booleans, null, and arrays
and plain objects of those. The refusal SHALL name where the value sits and never the value.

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

Enforced by: `apps/web/lib/audit/__tests__/writeAuditEntry.integration.test.ts`
`apps/web/lib/audit/__tests__/writeAuditEntry.test.ts`
`apps/web/lib/metrics/__tests__/handleMetricsRequest.test.ts`

## How it works

`apps/web/lib/audit/row.ts` builds every row with `buildAuditRow`: it maps the actor union
(`apps/web/lib/audit/actor.ts`) to the principal columns, checks the principal, and validates the
metadata with `parseAuditMetadata` (`apps/web/lib/audit/metadata.ts`). It imports nothing that opens
a connection, so a command holding only a postgres.js client inserts the same row.
`apps/web/lib/audit/events.ts` is the catalog, `AuditEventMap`, which maps each event to its
metadata type.

`writeRateLimitTripAudit` (`apps/web/lib/audit/index.ts`) is the one writer of a rate-limit trip; it
windows the entries with `countRateLimitTrip` (`apps/web/lib/rateLimit/tripCounter.ts`).

`writeAuditEntry` (`apps/web/lib/audit/writeAuditEntry.ts`) inserts through the transaction or
database it is given. `writeAuditEntryBestEffort` writes through the database and, on a failure,
logs it and increments a Redis counter (`apps/web/lib/audit/writeFailures.ts`), which
`apps/web/lib/metrics/collectMetrics.ts` reads at scrape time.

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

## Known limits

- GAP-9: the table has no constraint behind the principal checks yet, and `actor_user_id` still
  holds a foreign key with `ON DELETE SET NULL` on an insert-only table.
- GAP-88: writers that have not moved to `writeAuditEntry` still use `writeAudit`, which records no
  principal and still writes emails, names, file names and typed text into metadata.
