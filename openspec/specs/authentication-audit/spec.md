# Authentication audit

An operator can read, in the insert-only audit log, how far each sign-in got and who changed the
recovery codes. The entries follow the stage reached, never the endpoint that answered, and callers
of `auth.api.*` are recorded the same as requests through the HTTP route. Before a session exists
the actor is anonymous and the account it claims is only the target; no entry carries an email.

## Status

verified

## Requirements

### Requirement: A sign-in is audited by the stage it reaches

The system SHALL write `auth.login.password_verified` when a sign-in's password checks out,
`auth.login.succeeded` only when a session is established, and `auth.login.failed` with the stage,
`password` or `second_factor`, in its metadata when a stage fails. An entry written while no session
exists SHALL name an `anonymous` actor with the claimed account as its `user` target; an entry
written with an established session SHALL name that `user`, the session's row id, the role keys the
user holds, and the sign-in method: `password`, `password_totp` or `password_backup_code`.

#### Scenario: No second factor applies

- WHEN a password sign-in establishes a session directly
- THEN `auth.login.password_verified` and `auth.login.succeeded` are written as that user with the
  new session's id and method `password`, targeting the user

#### Scenario: A second factor is pending

- WHEN the password checks out and a second factor is still required
- THEN `auth.login.password_verified` is written as `anonymous` targeting the user, and
  `auth.login.succeeded` is not

#### Scenario: A second factor completes the sign-in

- WHEN a TOTP code or a recovery code completes a pending sign-in
- THEN `auth.login.succeeded` is written as the user with the new session's id and method
  `password_totp` or `password_backup_code`

#### Scenario: The password is wrong

- WHEN a password sign-in fails for an email that has an account
- THEN `auth.login.failed` is written as `anonymous`, targeting that account, with
  `stage: "password"` as its only metadata

#### Scenario: The email has no account

- WHEN a password sign-in fails for an email that has no account
- THEN `auth.login.failed` is written as `anonymous` with no target, and nothing in the entry names
  the email

#### Scenario: The second factor is wrong

- WHEN a TOTP code or a recovery code fails during a pending sign-in
- THEN `auth.login.failed` is written as `anonymous`, targeting the user, with
  `stage: "second_factor"` as metadata

#### Scenario: A signed-in user verifies a code outside a sign-in

- WHEN a user holding a session verifies a code, as the reconfigure dialog and a first enrolment do
- THEN no login entry is written, whether the code is right or wrong

#### Scenario: Neither a session nor a challenge

- WHEN a second factor is submitted with neither a session nor a pending sign-in
- THEN nothing is written, so an anonymous caller adds no row per request

#### Scenario: The route records nothing of its own

- WHEN a sign-in answers through the HTTP route
- THEN the route writes no login entry; it writes only the rate-limit entry when a limit refuses

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/auth/__tests__/authAudit.integration.test.ts` `apps/web/app/api/auth/[...all]/__tests__/route.test.ts`

### Requirement: Regenerating recovery codes is audited

The system SHALL write `auth.backup_codes.regenerated` as the session's user, with no sign-in
method, when recovery codes are replaced, and SHALL write nothing when the replacement is refused.

#### Scenario: The codes are replaced

- WHEN a signed-in user generates new recovery codes with the right password
- THEN one `auth.backup_codes.regenerated` entry is written as that user with the session's id,
  targeting the user

#### Scenario: The password is wrong

- WHEN the same request carries a wrong password
- THEN nothing is written and the saved codes stay

Enforced by: `apps/web/lib/auth/__tests__/authAudit.integration.test.ts`

### Requirement: The route's own entries name the session or no one

The system SHALL write `auth.password.changed`, `auth.backup_code.consumed` and
`auth.totp.disable_refused` as the session's user when the request carries a session, and as
`anonymous` when it does not. `auth.password_reset.email_requested` and every rate-limit trip of the
route SHALL be written as `anonymous`. None of these entries SHALL carry an email.

#### Scenario: A recovery code completes a sign-in

- WHEN a recovery code verifies on a request with no session
- THEN `auth.backup_code.consumed` is written as `anonymous`, targeting the account Better Auth
  answered with

#### Scenario: A reset is requested

- WHEN a password reset is requested for an email that has an account
- THEN `auth.password_reset.email_requested` is written as `anonymous` targeting that account; for
  an email with no account the entry has no target, and neither names the email

#### Scenario: A sign-in is rate limited

- WHEN Better Auth refuses a sign-in or sign-up on its limit
- THEN the trip entry is written as `anonymous` with the request path, and without the email

#### Scenario: Disabling two-factor is refused

- WHEN the refusal of `/two-factor/disable` is written
- THEN it names the session's user and targets them, or names `anonymous` with no target when the
  request has no session or the session read fails

<!-- prettier-ignore -->
Enforced by: `apps/web/app/api/auth/[...all]/__tests__/route.test.ts` `apps/web/app/api/auth/[...all]/__tests__/route.integration.test.ts`

## How it works

The `authAudit` plugin (`apps/web/lib/auth/authAudit.ts`, registered in
`apps/web/lib/auth/index.ts`) hooks Better Auth's pipeline, which runs for the HTTP route and for
`auth.api.*` alike. An `after` hook on `/sign-in/email` reads Better Auth's own answer: an error is
a password failure, and `newSession` is a completed sign-in; Better Auth's two-factor plugin clears
`newSession` for a pending one. A `before` hook on `/two-factor/verify-totp` and
`/two-factor/verify-backup-code` finds the sign-in's pending user from the challenge cookie and
leaves it on the request, because Better Auth consumes the challenge while it verifies; the `after`
hooks on the same paths then write the session or the second-factor failure. A request that holds a
session has no challenge and is not a sign-in.

`apps/web/lib/auth/auditContext.ts` reads the address and user agent from the endpoint context,
builds the `user` actor with its role keys, and builds the `user` target. Every entry here goes
through `writeAuditEntryBestEffort` (`openspec/specs/audit-trail/spec.md`), so a failed insert never
fails the sign-in it records.

`POST` in `apps/web/app/api/auth/[...all]/route.ts` keeps `sign-in` in its audited set only for the
rate-limit entry. `auth.backup_code.consumed`, `auth.password.changed`,
`auth.password_reset.email_requested` and `auth.totp.disable_refused` are written by the route
(`openspec/specs/two-factor-authentication/spec.md`).

## Decisions

### D1: The entries are written inside Better Auth, not by the route

`auth.api.*` callers never pass through the route, and the route sees only a response status, which
cannot tell a pending second factor from a session. Rejected: reading the route's response body for
`twoFactorRedirect`, which leaves server-side callers unaudited; a database hook on session
creation, which also fires for the session Better Auth creates and deletes for a pending sign-in and
for the rotation a first enrolment performs.

### D2: A second-factor failure with no challenge writes nothing

The challenge is what names the user, so without one there is no target and the request is
anonymous. `audit_logs` is insert-only, and the unauthenticated path sits in front of Better Auth's
per-address limit, which a forged `X-Forwarded-For` can dodge (GAP-4). Rejected: an entry without a
target, which an anonymous caller could write once per request.

### D3: Before a session the actor is anonymous and the claimed account is the target

A caller who has not finished signing in has proved nothing, so the entry cannot name them as the
user; the account they reached is what the entry is about. An email is never recorded: an
insert-only row cannot be pseudonymized when its person is erased, so an email with no account
leaves no trace of the claimed identity. Rejected: the email in metadata, which an unknown address
would leave forever; a keyed digest of an unknown email, which still links attempts to a person.

## Known limits

None.
