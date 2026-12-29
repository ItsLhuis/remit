# Instance ownership

A Remit instance is one business, run by one owner, with the three fixed roles `owner`, `accountant`
and `assistant`. Ownership is enforced on the server: an instance has exactly one business
organization, created only by setup, and no client can create, delete or otherwise reach an
organization route over HTTP.

## Status

verified

## Requirements

### Requirement: One organization per instance, created only by setup

The system SHALL answer every `/organization/*` route with `404` over HTTP, and SHALL refuse any
session-bearing organization creation with `403`; only setup's server-side system action creates the
one organization and makes its caller the `owner`.

#### Scenario: Create over HTTP is closed

- WHEN a caller posts to `/organization/create` over HTTP
- THEN the response is `404` and no organization is written

#### Scenario: A session-bearing server create is refused

- WHEN a signed-in user calls `auth.api.createOrganization` with its session headers
- THEN the call is refused with `403` and the code
  `YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION`, and no organization is written

#### Scenario: Setup's system action creates the owner

- WHEN `auth.api.createOrganization` is called with no session headers and `body.userId`
- THEN the one organization is created and that user is its `owner` member

#### Scenario: Path variants of a closed route are closed too

- WHEN an organization route is requested over HTTP with a trailing slash, a doubled slash,
  percent-encoding or a different case
- THEN it answers `404` like the canonical path and does not reach the handler

#### Scenario: A newly mounted organization route cannot appear open

- WHEN the installed organization plugin mounts an endpoint whose path starts with `/organization/`
- THEN that path is present in `disabledPaths`, so the route is closed over HTTP

Enforced by: `apps/web/lib/auth/__tests__/organizationRoutesClosed.integration.test.ts`

### Requirement: Organizations are never deleted

The system SHALL refuse every organization deletion: the route answers `404` over HTTP and a
server-side `auth.api.deleteOrganization` is refused with the code `ORGANIZATION_DELETION_DISABLED`.

#### Scenario: Delete over HTTP is closed

- WHEN a caller posts to `/organization/delete` over HTTP
- THEN the response is `404` and the organization is kept

#### Scenario: A server delete is refused

- WHEN `auth.api.deleteOrganization` is called with session headers for the existing organization
- THEN the call is refused with the code `ORGANIZATION_DELETION_DISABLED` and the organization is
  kept

Enforced by: `apps/web/lib/auth/__tests__/organizationRoutesClosed.integration.test.ts`

### Requirement: Setup is a singleton enforced in the database

The system SHALL hold at most one organization row and at most one settings row, each enforced by a
one-row unique index, so two simultaneous first setups resolve to one and the outcome never depends
on an application read.

#### Scenario: A second organization cannot be stored

- WHEN a second `organizations` row is inserted
- THEN the insert is refused by the `uq_single_organization` unique index

#### Scenario: A second settings row cannot be stored

- WHEN a second `settings` row is inserted
- THEN the insert is refused by the `uq_single_settings` unique index

Enforced by: `apps/web/database/__tests__/instanceSingletons.integration.test.ts`

### Requirement: Registration is admitted only for the first owner or a proven invitation

The system SHALL admit a registration only for the first owner, who claims the single-row `instance`
table, or for a sign-up carrying a pending, unexpired invitation whose invited address equals the
sign-up address; it SHALL refuse every other registration with no user written, and SHALL never
store the invitation id on the user. A registration SHALL be refused closed whenever the instance
already has a user, even if the `instance` marker row is absent. A closed instance SHALL refuse
before the address is looked up, so a new and an existing address — and an invalid invitation id —
receive the same answer and no account is revealed. A malformed invitation id SHALL be answered as
an invalid invitation, not as a failed query.

#### Scenario: The first user is admitted and claims the instance

- WHEN a sign-up carries no invitation and the `instance` table is empty
- THEN the user is created and the one `instance` row is claimed

#### Scenario: A second registration is refused

- WHEN a sign-up carries no invitation and the `instance` table is already claimed
- THEN the sign-up is refused with `403` and the code `REGISTRATION_CLOSED`, and no user is written

#### Scenario: Two first registrations at once leave one user

- WHEN two no-invitation sign-ups race on an empty instance
- THEN exactly one user and one `instance` row remain and the loser is refused with `403` and the
  code `REGISTRATION_CLOSED`, settled by the `instance` unique index rather than by a read

#### Scenario: A valid invitation is admitted without claiming the instance

- WHEN a sign-up carries a pending, unexpired invitation whose invited address equals the sign-up
  address
- THEN the user is created, the `instance` row is not claimed, and no `invitationId` is stored on
  the user

#### Scenario: An invitation to another address is refused

- WHEN a sign-up carries an invitation whose invited address differs from the sign-up address
- THEN the sign-up is refused with `403` and the code `INVITATION_INVALID`, and no user is written

#### Scenario: An expired or cancelled invitation is refused

- WHEN a sign-up carries an expired invitation or one whose status is not `pending`
- THEN the sign-up is refused with `403` and the code `INVITATION_INVALID`, and no user is written

#### Scenario: An invited address with no invitation id is refused once the instance is claimed

- WHEN an invited address signs up carrying no invitation id and the `instance` table is already
  claimed
- THEN the sign-up is refused with `403` and the code `REGISTRATION_CLOSED`, and no user is written

#### Scenario: A user without the marker row keeps registration closed

- WHEN a sign-up carries no invitation, a user already exists, and the `instance` table is empty
- THEN the sign-up is refused with `403` and the code `REGISTRATION_CLOSED`, and no `instance` row
  is written

#### Scenario: A malformed invitation id is answered as an invalid invitation

- WHEN a sign-up carries an invitation id that is not a well-formed uuid
- THEN the sign-up is refused with `403` and the code `INVITATION_INVALID`, and no user is written

#### Scenario: A new and an existing address get the same answer on a closed instance

- WHEN an anonymous sign-up on a claimed instance uses an address that already has an account, or a
  new address, or an invalid invitation id
- THEN both receive the same `403` refusal (`REGISTRATION_CLOSED`, or `INVITATION_INVALID` for the
  invalid id) and the existing account is never revealed as `USER_ALREADY_EXISTS`

Enforced by: `apps/web/lib/auth/__tests__/registrationGate.integration.test.ts`

### Requirement: A caller's role is the business organization's member role

The system SHALL resolve a caller's role from their member row in the single business organization,
never from the active organization the session carries; a caller who is not a member of that
organization resolves to no role. Resolving a member's role selects and activates the business
organization for the session, and that is the only active-organization write — it never creates or
repairs a membership.

#### Scenario: A member resolves to their business-organization role

- WHEN a member of the business organization is resolved
- THEN the role is their member row's role, and the business organization is set as the session's
  active organization

#### Scenario: A non-member resolves to no role

- WHEN a caller who is not a member of the business organization is resolved, even with another
  organization set active and even if a stray second organization row exists
- THEN the role is `null` and the active organization is not rewritten

#### Scenario: `requireRole` refuses a non-member

- WHEN `requireRole` resolves a `null` role
- THEN it answers `notFound()`

#### Scenario: A mutation gate refuses a non-member

- WHEN a `getCurrentRole`-based mutation gate resolves a `null` role
- THEN it returns `{ error }` and writes nothing

#### Scenario: An API token whose creator is not a member is refused

- WHEN an API request carries a token whose creator is not a member of the business organization
- THEN the request is refused

#### Scenario: The document, attachment and upload routes enforce the business-organization role

- WHEN a signed-in user who is not a member of the business organization requests
  `/api/documents/[type]/[id]`, `/api/attachments/[id]` or posts to `/api/upload/[type]`
- THEN the document and attachment routes answer `404` and read no object, the upload route answers
  `403` and stores nothing, while a member of any role is served

Enforced by: `apps/web/lib/auth/__tests__/session.test.ts`, `apps/web/__tests__/proxy.test.ts`,
`apps/web/features/api/__tests__/routes.integration.test.ts`,
`apps/web/app/api/documents/[type]/[id]/__tests__/route.integration.test.ts`,
`apps/web/app/api/attachments/[id]/__tests__/route.integration.test.ts`,
`apps/web/app/api/upload/[type]/__tests__/route.integration.test.ts`

## How it works

Registration goes through Better Auth's `/sign-up/email`. `databaseHooks.user.create.before` in
`apps/web/lib/auth/index.ts` runs the gate in `apps/web/lib/auth/registrationGate.ts` before any
`users` row is written. A sign-up carrying an `invitationId` is admitted only when that invitation
is pending, unexpired and addressed to the sign-up's own email — read once, validated, and never
stored on the user. A sign-up with no `invitationId` claims the single-row `instance` table
(`apps/web/database/schema/instance.ts`); its unique index settles two simultaneous first
registrations down to one user, refusing the loser's claim before its user is written. Anything else
is refused with `403`.

`apps/web/lib/auth/index.ts` lists every organization endpoint the Better Auth organization plugin
mounts in the top-level `disabledPaths`, so the router answers `404` from those paths before any
handler runs. The organization plugin sets `allowUserToCreateOrganization: false` and
`disableOrganizationDeletion: true`, which refuse a session-bearing create and any delete even on a
direct `auth.api.*` call. Setup creates the one organization in `createOwnedOrganization`
(`apps/web/features/setup/mutations.ts`) as a system action — `auth.api.createOrganization` with
`body.userId` and no session headers — the one path that bypasses the create check and makes the
caller the `owner`. The team server actions (`apps/web/features/team/mutations.ts`) keep managing
membership through `auth.api.*`, which runs server-side and never passes through `disabledPaths`.

Every gate resolves a caller's role from their member row in the single business organization, never
from the active organization the session carries: `getCurrentRole` (`apps/web/lib/auth/session.ts`),
which also sets that organization active so team `auth.api.*` calls keep working, `getMemberRole`
(`apps/web/features/api/queries.ts`) behind API tokens, and the `hasMembership` bounce in
`apps/web/proxy.ts`. A non-member resolves to `null`, which every gate refuses. The document,
attachment and upload routes (`apps/web/app/api/documents/[type]/[id]/route.ts`,
`apps/web/app/api/attachments/[id]/route.ts`, `apps/web/app/api/upload/[type]/route.ts`) resolve
that role themselves after their session check and refuse a non-member, because `proxy.ts` leaves
`/api/upload/` out of its matcher.

## Decisions

### D1: Organization routes are closed with `disabledPaths`, not per-route guards

Every organization endpoint is listed in `disabledPaths` so the router refuses it over HTTP before
the handler, and the write path stays the server actions' `auth.api.*` calls, which carry Remit's
audit entry, events and session revocation. Rejected: leaving the routes open and guarding each one,
because a direct HTTP call would still skip the orchestration the server actions own, and a newly
added endpoint would default to open.

### D2: The one organization is created by a system action, never by a client

`allowUserToCreateOrganization: false` refuses any session-bearing create, and setup creates the one
organization with `body.userId` and no headers — the only path the check leaves open. Rejected:
allowing the signed-in setup user to create it over its own session, because that same path would
let any signed-in user create a second organization.

### D3: The registration gate is a `before` hook, not `after`

The gate runs as `databaseHooks.user.create.before`, so a refusal aborts the sign-up before any
`users` row is written. Rejected: an `after` hook, because the drizzle adapter does not wrap the
create in a real transaction without `transaction: true` (out of scope, GAP-107), so a failed
`after` throw would leave the created user behind.

### D4: The first claim is a database row, with no setup code

The operator registers immediately after installing, and reinstalls if the first visit shows the
login page rather than registration (`docs/operations/INSTALL.md`). The claim is the `instance` row,
so a lost race or a failed first registration simply surfaces the login page and the operator
reinstalls; a database row plus that operator guidance is enough, with no second secret to manage.
Rejected: a setup-time bootstrap token or an environment flag, which would add a secret to carry for
a guard the database already makes.

## Known limits

- GAP-188: if the first registration claims the `instance` row but the user creation that follows it
  fails, the row persists with no owner, so the next visit shows the login page and no one can sign
  in; the remedy is to reinstall, per `docs/operations/INSTALL.md` (owner: see
  `openspec/backlog.md`).
