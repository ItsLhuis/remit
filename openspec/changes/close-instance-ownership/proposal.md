# close-instance-ownership

## Product position

A Remit instance is one business, run by one owner, with a fixed set of roles (`owner`,
`accountant`, `assistant`). Today that ownership is not enforced on the server: anyone who can reach
a running instance can take it over. This closes the hole before the first release, while there is
still no deployed instance to protect and no compatibility to keep.

The defect, confirmed against the running production build on the isolated test stack
(`docker-compose.test.yml`), on an instance that already has an owner, a business organization and
settings:

- **Open sign-up (GAP-148).** `POST /api/auth/sign-up/email` answers `200` for a stranger. Sign-up
  is enabled with no gate (`apps/web/lib/auth/index.ts`), and the `/register` proxy guard only
  governs the page, not the Better Auth route (the route is a public API path in `proxy.ts`).
- **Open organization creation (GAP-148).** That stranger then calls
  `POST /api/auth/organization/create` and gets `200`. The organization plugin allows any signed-in
  user to create one, with no limit. After the call the database holds two organizations and two
  `owner` memberships; `uq_member_owner_per_org` does not stop this because it is one owner _per
  organization_.
- **Role read from the active organization (GAP-148).** `getCurrentRole`
  (`apps/web/lib/auth/session.ts`) returns the active organization's member role, and on failure
  falls back to _any_ membership for the user id. Either way the stranger resolves to `owner`. In
  the reproduction they then changed the instance's default currency (EUR → JPY, which rescales
  every stored rate and fee), minted an owner-scoped API token, and passed the `proxy.ts` dashboard
  guard. The same role feeds API-token and MCP access, so the takeover reaches those surfaces too.
- **Unguarded setup race (GAP-149).** `saveBusinessProfile` (`apps/web/features/setup/mutations.ts`)
  and the settings row have no one-row constraint. Two first setups at the same time leave two
  settings rows and two organizations; forced-interleaving tests produced exactly that.

The owner has approved the policy and its answers. This change makes the code match it.

## Scope

- In:
  - Registration (`POST /sign-up/email`) succeeds only when the instance has no user yet (the first
    owner) **or** the request carries a pending, unexpired invitation proven by its own id together
    with its email. The email alone is never enough: it would let a stranger pre-empt an invitee's
    account.
  - Two simultaneous first registrations leave exactly one user, settled by a database constraint,
    not by the hook's read.
  - Every `/organization/*` route is closed over HTTP, and organizations are never created or
    deleted by any client. Only setup creates the one organization, server-side.
  - Roles are read from the business organization, never from the caller's active organization.
  - One-row database constraints make a second organization and a second settings row unstorable, so
    two simultaneous setups resolve to one.
  - The document, attachment and upload routes check the caller's role in the business organization
    themselves, because `proxy.ts` leaves `/api/upload/` out of its matcher and so guards none of
    them.
  - Every gate above is enforced on the server; no client check is load-bearing.
  - A new capability spec, `instance-ownership`, states the resulting behaviour, and the security
    and auth rules gain the invariants a reviewer must keep.
  - Tests reproduce each path of the hole and prove it closed, including a guard test that lists the
    installed plugin's organization endpoints so a new one cannot appear open.
- Out:
  - The second (portal/external) Better Auth instance, SSO/SCIM provisioning, custom roles, and the
    authorization catalog. Those are their own backlog changes (`portal-accounts`, `enterprise-sso`,
    `authorization-catalog`); this change assumes exactly the three fixed roles and one organization
    that exist today.
  - Turning on the drizzle adapter's `transaction: true` (GAP-107): it changes every Better Auth
    `runWithTransaction` into a real transaction and belongs to the SSO/SCIM work. The single-user
    guard here is designed not to need it.
  - Any change to what each role may do once resolved (the role matrix in ARCHITECTURE.md is
    unchanged).
  - Password reset, email change, TOTP setup/reconfigure and the audit of auth flows: unchanged.
  - Hosted/control-plane provisioning of instances (`control-plane`).

## Decisions (owner-approved)

- **No setup code for the first claim.** The install flow already tells the operator to register
  right after installing, and `docs/operations/INSTALL.md` says to reinstall if the first visit
  shows the login page (`scripts/host/install.sh`). The claim is a database row, so a lost race or a
  failed first registration shows the login page and the operator reinstalls; no second secret to
  manage.
- **The invitation rides on `/sign-up/email`.** The invitee's sign-up carries `invitationId` as a
  field the registration hook validates (pending, unexpired, invited email equals the sign-up email)
  and never stores. One registration endpoint; the existing invitee UI is kept.
- **Inviting someone who already has an account is unchanged.** They sign in and then accept with
  the invitation id (the id-and-email proof still holds); `AcceptInvitationForm` keeps its existing
  branch for an account that exists.

## How it is closed — every auth/organization endpoint an instance exposes

Better Auth 1.7.25 with `emailAndPassword`, `twoFactor` and `organization` (plus Remit's
`auth-audit` and `totp-reconfigure` plugins) mounts the endpoints below under `/api/auth`. "May call
today" is from driving the installed version in memory and the built server over HTTP; each closing
below was validated the same way.

Account/session endpoints — correct today, unchanged:

- `sign-in/email`, `sign-out`, `request-password-reset`, `reset-password`, `reset-password/:token`,
  `send-verification-email`, `verify-email`: anonymous or email-gated by design; rate-limited.
- `change-password`, `change-email`, `update-user`, `update-session`, `delete-user`,
  `revoke-session`, `revoke-sessions`, `revoke-other-sessions`, `list-sessions`, `list-accounts`,
  `link-social`, `unlink-account`, `account-info`, `refresh-token`, `get-access-token`: scoped to
  the caller's own session. `update-session` rejects unknown fields (`FIELD_NOT_ALLOWED`), so a
  client cannot set `activeOrganizationId` through it; `delete-user` is not enabled.
- `two-factor/enable|verify-totp|verify-backup-code|generate-backup-codes|...`: session-scoped;
  `two-factor/disable` is refused by Remit's route before Better Auth (`security.md`).

Endpoints that carry the hole, and how each is closed:

| Endpoint                                  | May call today                                       | How it is closed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /sign-up/email`                     | anyone                                               | a `databaseHooks.user.create.before` hook allows a no-invitation sign-up only by claiming the single-row `instance` table (the claim's unique index refuses a second, so the loser is refused _before_ any user is written); an `invitationId` in the body is validated (pending, unexpired, email matches) and never stored; anything else is `403`. The `before` hook is used, not `after`, because without the adapter's `transaction: true` a failed `after` hook leaves the user behind (verified against the test database). Rate limit unchanged. |
| every `POST`/`GET` `/organization/*`      | any signed-in user (create), owner (most), reads     | `disabledPaths` lists every organization path, so each answers `404` over HTTP. No client code calls one; a direct call would skip Remit's audit entry, events and session revocation. The server actions keep using `auth.api.*`, which runs server-side and bypasses `disabledPaths`. A guard test enumerates the installed organization plugin's endpoints and fails if one is missing from `disabledPaths`, so a newly added or newly enabled endpoint cannot appear open.                                                                           |
| `POST /organization/create` (server-side) | any signed-in user                                   | `allowUserToCreateOrganization: false` refuses any session-bearing call (`403`). Setup creates the one organization as a system action (`body.userId`, no session headers), the one path that bypasses the check; `disableOrganizationDeletion: true` closes deletion server-side too.                                                                                                                                                                                                                                                                   |
| role resolution behind every gate         | reads the _active_ organization, then any membership | `getCurrentRole` (and `features/api/queries.ts`'s `getMemberRole`, and `proxy.ts`'s membership bounce) resolve the single business organization and the caller's member row in it, ignoring active-organization state; a non-member resolves to `null`, which every gate refuses.                                                                                                                                                                                                                                                                        |

Other trust points audited:

- API tokens (`apps/web/features/api/authenticate.ts`, `services/apiAccess.ts`) take the creator's
  role from `getMemberRole(userId)` and re-read it every request, so fixing role resolution narrows
  them; a token whose creator is not a member of the business organization resolves to no role and
  is refused. MCP (`apps/web/features/mcp/handleMcpRequest.ts`) admits every call through the same
  `authenticateApiRequest`, so it inherits the fix.
- Document, attachment and upload routes (`app/api/documents/[type]/[id]`,
  `app/api/attachments/[id]`, `app/api/upload/[type]`) check only that a session exists today.
  `proxy.ts` does not cover them — its matcher excludes `/api/upload/` outright, and a session with
  no membership would otherwise reach all three — so each route gains its own check of the caller's
  role in the business organization, and each is tested with a session that has no membership.

## Spec impact

- Added (new `instance-ownership` spec):
  - **Registration is admitted only for the first owner or a proven invitation**, and a second
    simultaneous first registration is refused by the database, leaving one user.
  - **One organization per instance, created only by setup; every `/organization/*` route is closed
    over HTTP.**
  - **Organizations are never deleted.**
  - **A caller's role is the business organization's member role**, and the document, attachment and
    upload routes enforce it themselves.
  - **Setup is a singleton** — one settings row and one organization, enforced in the database.
- Modified: none (no prior spec covers this capability).
- Removed: none.
- Unchanged behaviour that must survive: first-owner registration through `/register`; the invitee
  accept flow (`/invite/[invitationId]`, sign in or sign up then accept); exactly one `owner` per
  organization; the TOTP setup gate in `proxy.ts`; the role matrix for real members
  (owner/accountant/assistant reads and writes); password reset and change-email flows; the auth
  audit entries; the team server actions continuing to work through `auth.api.*`.

## Test plan — reproduce each path, then prove it closed

Integration tests (`*.integration.test.ts`, real Better Auth against the test database) unless
noted.

1. Registration — first user: on an empty instance `sign-up/email` succeeds, claims the `instance`
   row, and the user becomes the owner through setup.
2. Registration — closed: on an instance that has a user, `sign-up/email` with no invitation is
   refused (`403`), and no `users` row is written.
3. Registration — two at once: two simultaneous first `sign-up/email` calls leave exactly one user
   and one `instance` row; the loser is refused. (Settled by the database, not the hook's read.)
4. Registration — valid invitation: `sign-up/email` carrying a pending invitation's id and its exact
   email succeeds, does not claim the `instance` row, and the invitee can then accept.
5. Registration — email without id, id with the wrong email, a cancelled invitation, and an expired
   invitation: each refused; `invitationId` is never persisted on the user.
6. Organization — every `/organization/*` route refused over HTTP (`404`); a guard test enumerates
   the installed plugin's organization endpoints and asserts each is in `disabledPaths`.
7. Organization — server-side create/delete: a session-bearing `auth.api.createOrganization` is
   refused; `auth.api.deleteOrganization` is refused; the database gains no organization and keeps
   the one it has.
8. Organization — setup still works: first setup creates exactly one organization with the owner as
   its `owner`, via the system-action path, and the team server actions still invite, change a role
   and remove a member through `auth.api.*`.
9. Roles: `getCurrentRole` returns the correct role for a member of the business organization;
   returns `null` for a user who is not a member (even with an active organization set, and even if
   a stray second organization somehow exists); `requireRole` turns `null` into `notFound()`, and
   every `getCurrentRole`-based mutation gate returns `{ error }`.
10. Setup race: two first setups driven with interleaved transactions
    (`apps/web/tests/integration/heldTransactions.ts`) leave one settings row and one organization;
    the loser is refused and a retry finds the instance set up.
11. API token / MCP: a token whose creator is not a member of the business organization is refused;
    a token follows its creator's current business-organization role.
12. Document, attachment and upload routes: each refuses a session whose user has no membership in
    the business organization, and serves a real member.
13. Proxy (`apps/web/__tests__/proxy.test.ts`): a session whose user is not a member of the business
    organization is bounced to `/login`; a member passes.
14. End-to-end (`apps/web/tests/e2e/auth.spec.ts` and the invite flow): the first owner registers
    and completes setup; the invitee accepts via their link; a second anonymous registration attempt
    is refused.

## Open questions

None — Gate 1 approved.

## Gate 1

approved
