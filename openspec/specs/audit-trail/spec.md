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
Enforced by: `apps/web/lib/audit/__tests__/rateLimitTrip.integration.test.ts` `apps/web/features/mcp/__tests__/mcpServer.integration.test.ts` `apps/web/features/api/__tests__/routes.integration.test.ts`

### Requirement: A public link is named by the document that holds it

The system SHALL write the entries of the public token routes as a `public_link` actor whose id is
the invoice, proposal or contract that holds the token, with `link_otp` once a one-time code has
been verified and `link` otherwise, and SHALL record neither the token nor an email. A proposal
response and a contract signature SHALL write their entry in the transaction that records them, and
the address a proposal's spent code was mailed to SHALL be kept on the proposal, not in the entry.

#### Scenario: A client accepts a proposal with a code

- WHEN a client verifies a code and accepts or declines a proposal
- THEN the entry names the proposal as a `public_link` actor with `link_otp` and the spent code's
  id, carries no email, and the proposal holds the address the code was mailed to

#### Scenario: A client asks for a code

- WHEN a code is requested, for an address on record or not
- THEN the entry names the proposal as a `public_link` actor with `link`, and carries neither
  address

#### Scenario: A client signs a contract

- WHEN a client signs a contract through its link
- THEN the entry names the contract as a `public_link` actor with `link` and the signature id, and
  the signer's name and email stay on the signature

#### Scenario: A client starts a card payment

- WHEN a client starts a checkout from an invoice link
- THEN the entry names the invoice as a `public_link` actor with `link`

#### Scenario: The entry of a response cannot be written

- WHEN the entry of a proposal response or a contract signature fails to insert
- THEN the response or the signature is not recorded either, and the client is told it failed

<!-- prettier-ignore -->
Enforced by: `apps/web/features/proposals/__tests__/publicResponseAudit.integration.test.ts` `apps/web/features/proposals/__tests__/publicResponse.integration.test.ts` `apps/web/features/contracts/__tests__/publicSigning.integration.test.ts` `apps/web/features/payments/__tests__/stripeCheckout.integration.test.ts`

### Requirement: An assistant's tool call names the token that made it

The system SHALL write `mcp.tool.called` as the `api_token` actor acting for the user who created
the token, with no token id in the metadata, and the MCP settings page SHALL list each call under
the token named by its actor, or, for an entry written before the token was its actor, under the
token its metadata names.

#### Scenario: An assistant calls a tool

- WHEN an assistant calls a tool with a token
- THEN the entry names the token as the actor, its creator as the on-behalf-of user and the
  creator's role, and the owner sees the call under that token's name and prefix

#### Scenario: A call recorded before the token was the actor

- WHEN an entry names its token only in `metadata.apiTokenId`
- THEN the owner still sees the call under that token

<!-- prettier-ignore -->
Enforced by: `apps/web/features/mcp/__tests__/mcpExposure.integration.test.ts` `apps/web/features/settings/mcp/__tests__/queries.integration.test.ts`

### Requirement: A team invitation is named by the digest of its id

The system SHALL write `team.member.invited` and `team.invitation.canceled` as the signed-in owner,
targeting `team_invitation` with the lowercase hex SHA-256 of the invitation id, and SHALL record
neither the invitation id, which is the bearer credential of its link, nor the invited email.

#### Scenario: The owner invites someone

- WHEN the owner invites an address and later cancels the invitation
- THEN both entries carry the same digest as their target, the owner as a `user` actor with the
  session row id, and neither the invitation id nor the address

<!-- prettier-ignore -->
Enforced by: `apps/web/features/team/__tests__/mutations.integration.test.ts` `apps/web/features/team/services/__tests__/invitationAuditId.test.ts`

### Requirement: A signed-in action names the user and the session it ran under

The system SHALL write the entries of every signed-in action, and of the data export and report PDF
downloads, as a `user` actor with the session's row id and the role the action was allowed under.
Where the action's write already runs in a transaction, the entry SHALL be written in that
transaction; elsewhere it SHALL be written best-effort after the write. `contract.terminated` SHALL
NOT carry the termination reason, an attachment entry SHALL name the file by its id, MIME type and
size and never by its name, and an expense export SHALL record only whether a search was made.

#### Scenario: The owner creates and sends an invoice

- WHEN the owner creates an invoice and sends it
- THEN both entries name the owner as a `user` actor with the session row id and the role `owner`

#### Scenario: The entry of a transactional write cannot be written

- WHEN the entry of an invoice, credit note, proposal or contract create, a recorded payment, an
  attachment, a new client contact or a client erasure fails to insert
- THEN that write is not stored either, no number is claimed, and the action returns an error

#### Scenario: The owner marks an invoice paid

- WHEN the owner marks an invoice paid and the `invoice.paid` entry fails to insert
- THEN the payment that settles it is not booked either

#### Scenario: The owner terminates a contract

- WHEN the owner terminates a contract with a reason
- THEN the entry carries the previous status and the termination time, and not the reason

#### Scenario: The owner attaches and removes a file

- WHEN the owner attaches a file to a client and later removes another
- THEN both entries carry the MIME type and the size, and neither carries the file name

#### Scenario: Searched expenses are exported

- WHEN expenses are exported with a search term
- THEN the entry records `searched: true` in its filters and not the term

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/__tests__/mutations.integration.test.ts` `apps/web/features/creditNotes/__tests__/mutations.integration.test.ts` `apps/web/features/proposals/__tests__/mutations.integration.test.ts` `apps/web/features/contracts/__tests__/mutations.integration.test.ts` `apps/web/features/payments/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/mutations.integration.test.ts` `apps/web/features/leads/__tests__/mutations.integration.test.ts` `apps/web/features/clients/__tests__/mutations.integration.test.ts` `apps/web/features/clients/__tests__/contactMutations.integration.test.ts` `apps/web/features/clients/__tests__/forget.integration.test.ts` `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/tasks/__tests__/mutations.integration.test.ts` `apps/web/features/timeTracking/__tests__/mutations.integration.test.ts` `apps/web/features/expenses/__tests__/mutations.integration.test.ts` `apps/web/features/attachments/__tests__/mutations.integration.test.ts` `apps/web/features/templates/__tests__/mutations.integration.test.ts` `apps/web/features/activityLog/__tests__/mutations.integration.test.ts` `apps/web/features/trash/__tests__/purge.integration.test.ts` `apps/web/features/dataExport/__tests__/mutations.integration.test.ts` `apps/web/features/reports/__tests__/mutations.integration.test.ts` `apps/web/features/reports/__tests__/pdfExport.integration.test.ts` `apps/web/app/api/exports/[id]/__tests__/route.integration.test.ts` `apps/web/app/api/report-exports/[id]/__tests__/route.integration.test.ts` `apps/web/features/settings/api/__tests__/mutations.integration.test.ts` `apps/web/features/settings/backup/__tests__/mutations.integration.test.ts` `apps/web/features/settings/email/__tests__/mutations.integration.test.ts` `apps/web/features/settings/invoicing/__tests__/mutations.integration.test.ts` `apps/web/features/settings/mcp/__tests__/mutations.integration.test.ts` `apps/web/features/settings/payment/__tests__/mutations.integration.test.ts` `apps/web/features/settings/tax-rates/__tests__/mutations.integration.test.ts` `apps/web/features/settings/webhooks/__tests__/mutations.integration.test.ts`

### Requirement: A job, the Stripe webhook and a host command are named as themselves

The system SHALL write a worker job's entries as a `system` actor named by its `JobMap` name, on
behalf of the user its own row names as requester; a verified Stripe event's as the `system` actor
`stripe.webhook` with `provider_signature`, and one whose signature fails as `anonymous`; and a
`remit:*` command's as its `host_cli` actor with `host_shell`. The retention purge, export expiry,
reset, seed, host password reset and each table of a key rotation SHALL write their entry in their
own transaction, and the host password reset SHALL name the user only as its target.

#### Scenario: A requested export finishes

- WHEN the export job completes or fails
- THEN the entry names `data_export.assemble` acting for the user who requested the export

#### Scenario: A scheduled backup and an operator's

- WHEN the schedule takes an archive and an operator runs `remit:backup`
- THEN the first entry names the job `backup.run.sweep` and the second the command `remit:backup`

<!-- prettier-ignore -->
Enforced by: `apps/web/features/dataExport/__tests__/export.integration.test.ts` `apps/web/features/dataExport/__tests__/expiry.integration.test.ts` `apps/web/features/backups/__tests__/scheduledBackup.integration.test.ts` `apps/web/scripts/core/backup/__tests__/backup.integration.test.ts` `apps/web/features/payments/__tests__/stripeWebhook.integration.test.ts` `apps/web/features/invoices/__tests__/pdfRenderJob.integration.test.ts` `apps/web/features/invoices/__tests__/lateFees.integration.test.ts` `apps/web/features/email/__tests__/documentEmail.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `apps/web/features/reports/__tests__/pdfRenderJob.integration.test.ts` `apps/web/features/webhooks/__tests__/delivery.integration.test.ts` `apps/web/features/trash/__tests__/purge.integration.test.ts` `apps/web/scripts/core/restore/__tests__/restore.integration.test.ts` `apps/web/scripts/core/resetData/__tests__/resetData.integration.test.ts` `apps/web/scripts/core/seedDemo/__tests__/seedDemo.integration.test.ts` `apps/web/scripts/core/keyRotation/__tests__/rotateEncryptionKey.integration.test.ts`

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

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/audit/__tests__/writeAuditEntry.integration.test.ts` `apps/web/lib/audit/__tests__/writeAuditEntry.test.ts` `apps/web/lib/metrics/__tests__/handleMetricsRequest.test.ts`

## How it works

`buildAuditRow` (`apps/web/lib/audit/row.ts`) builds every row: it maps the actor union
(`apps/web/lib/audit/actor.ts`) to the principal columns, checks the principal, and validates the
metadata with `parseAuditMetadata` (`apps/web/lib/audit/metadata.ts`) against the catalog
`AuditEventMap` (`apps/web/lib/audit/events.ts`). `writeAuditEntry`
(`apps/web/lib/audit/writeAuditEntry.ts`) inserts it through the transaction or database it is
given; `writeAuditEntryBestEffort` logs a failure and increments a Redis counter
(`apps/web/lib/audit/writeFailures.ts`) that `apps/web/lib/metrics/collectMetrics.ts` reads.
`writeRateLimitTripAudit` (`apps/web/lib/audit/index.ts`) windows rate-limit trips with
`countRateLimitTrip` (`apps/web/lib/rateLimit/tripCounter.ts`).

The public writers live in `apps/web/features/proposals/publicResponse.ts`,
`apps/web/features/contracts/publicSigning.ts` and `apps/web/features/payments/stripeCheckout.ts`.
`runMcpTool` (`apps/web/features/mcp/runTool.ts`) writes the tool calls that
`getMcpSettingsPageData` (`apps/web/features/settings/mcp/queries.ts`) lists, and
`toInvitationAuditId` (`apps/web/features/team/services/invitationAuditId.ts`) names an invitation.

Signed-in writers build their entry from their role gate's context (`mutationContext.ts` in the
document features) through `toSessionAuditEntry` (`apps/web/lib/auth/auditContext.ts`). The
`AppliedPaymentAudit` callback (`apps/web/features/payments/paymentWrites.ts`) and the
`ForgottenClientAudit` callback (`apps/web/features/clients/forget.ts`) run inside the transaction
that books a payment or erases a client, so `invoice.paid` and `client.forgotten` commit with it.

Jobs name themselves with `jobAuditActor` (`apps/web/lib/audit/actor.ts`). The `remit:*` commands
load the database only after their environment, so they build rows with `buildAuditRow` rather than
import the writer: `writeOperationalAudit` (`apps/web/scripts/core/audit/operationalAudit.ts`)
inserts them through `insertAuditRowWithDrizzle` (`apps/web/lib/audit/drizzleInsert.ts`), which
takes the executor and table as arguments, and key rotation, holding only a postgres.js client,
through `insertAuditRowWithPostgres` (`apps/web/lib/audit/postgresInsert.ts`).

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
- GAP-88: rows written before the writers moved still carry emails, names, file names and typed text
  in their metadata, and no principal.
