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

The owner has settled the policy. This change makes the code match it.

## Scope

- In:
  - Registration (`POST /sign-up/email`) succeeds only when the instance has no user yet (the first
    owner) **or** the request carries a pending, unexpired invitation proven by its own id together
    with its email. The email alone is never enough: it would let a stranger pre-empt an invitee's
    account.
  - Organization creation and deletion are closed to every client. Only setup creates the one
    organization, server-side.
  - Roles are read from the business organization, never from the caller's active organization.
  - One-row database constraints make a second organization and a second settings row unstorable, so
    two simultaneous setups resolve to one.
  - Every gate above is enforced on the server; no client check is load-bearing.
  - A new capability spec, `instance-ownership`, states the resulting behaviour, and the security
    and auth rules gain the invariants a reviewer must keep.
  - Tests reproduce each path of the hole and prove it closed.
- Out:
  - The second (portal/external) Better Auth instance, SSO/SCIM provisioning, custom roles, and the
    authorization catalog. Those are their own backlog changes (`portal-accounts`, `enterprise-sso`,
    `authorization-catalog`); this change assumes exactly the three fixed roles and one organization
    that exist today.
  - Any change to what each role may do once resolved (the role matrix in ARCHITECTURE.md is
    unchanged).
  - Password reset, email change, TOTP setup/reconfigure and the audit of auth flows: unchanged.
  - Hosted/control-plane provisioning of instances (`control-plane`).

## Capabilities touched

- `instance-ownership` (`openspec/specs/instance-ownership/spec.md`, new) — registration admission,
  the single organization, the single owner, role resolution, and the setup singleton.
- `two-factor-authentication` (`openspec/specs/two-factor-authentication/spec.md`) — unchanged
  behaviour, referenced only because setup's TOTP gate and the `proxy.ts` membership bounce sit next
  to this work; no requirement changes.

## Current exposure — every auth/organization endpoint an instance exposes

Better Auth 1.7.25 with `emailAndPassword`, `twoFactor` and `organization` (plus Remit's
`auth-audit` and `totp-reconfigure` plugins) mounts the endpoints below under `/api/auth`. "Who may
call today" is from driving the installed version in memory and the built server over HTTP.

Account/session endpoints — correct today, unchanged by this change:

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

| Endpoint                                                                                                                   | May call today                                                                        | Should call                                                  | How it is closed                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /sign-up/email`                                                                                                      | anyone                                                                                | the first owner, or an invitee proving id+email              | a Better Auth `before` hook on the path allows sign-up only when no user exists, or a pending unexpired invitation matches the submitted `invitationId` **and** email; else `403`. Rate limit unchanged.                                                                          |
| `POST /organization/create`                                                                                                | any signed-in user                                                                    | nobody over the wire; setup only, server-side                | `disabledPaths` returns `404` for the HTTP route; `allowUserToCreateOrganization: false` refuses any session-bearing call (`403`), including a server call made with headers. Setup creates as a system action (`body.userId`, no headers), the one path that bypasses the check. |
| `POST /organization/delete`                                                                                                | the owner                                                                             | nobody                                                       | `disableOrganizationDeletion: true` (`404 ORGANIZATION_DELETION_DISABLED`) and `disabledPaths`.                                                                                                                                                                                   |
| role resolution behind every gate                                                                                          | reads the _active_ organization, then any membership                                  | reads the caller's membership in _the_ business organization | `getCurrentRole` resolves the single organization and the caller's member row in it, ignoring active-organization state; a non-member resolves to `null`, which every gate refuses. `proxy.ts`'s membership bounce keys on the same organization.                                 |
| `POST /organization/invite-member`, `cancel-invitation`, `update-member-role`, `remove-member`, `leave`, `update`          | permission-gated to the owner by `hasPermission`                                      | unchanged (owner, server-side via team mutations)            | already owner-gated; once creation is closed no second organization exists, so a stranger has no organization in which they are "owner". No change beyond role resolution.                                                                                                        |
| `accept-invitation`, `reject-invitation`, `get-invitation`, `list*`, `get-*`, `set-active`, `check-slug`, `has-permission` | reads/accept; accept already requires the invitation email to equal the session email | unchanged                                                    | `accept-invitation` refusing a mismatched email is why the id and email _together_ are the proof; the registration gate extends the same check to sign-up itself.                                                                                                                 |

Other trust points audited and found sound once role resolution is fixed:

- API tokens (`apps/web/features/api/authenticate.ts`, `services/apiAccess.ts`) take the creator's
  role from `getMemberRole(userId)` and re-read it every request, so fixing role resolution narrows
  them too; a token minted by someone with no business-organization membership resolves to no role
  and is refused.
- MCP (`apps/web/features/mcp/handleMcpRequest.ts`) admits every call through the same
  `authenticateApiRequest`, so it inherits the fix; no separate gate.
- Document, attachment and upload routes (`app/api/documents`, `app/api/attachments`,
  `app/api/upload`) require only a session by design (any role may read a document); they do not
  read a role and are out of scope, but the test plan records that a sessionful non-member reaches
  them — acceptable because `proxy.ts` will bounce a non-member session, which this change makes
  correct.

## Spec impact

- Added (new `instance-ownership` spec):
  - **Registration is admitted only for the first owner or a proven invitation.**
  - **One organization per instance, created only by setup.**
  - **Organizations are never deleted.**
  - **A caller's role is the business organization's member role.**
  - **Setup is a singleton** — one settings row and one organization, enforced in the database.
- Modified: none (no prior spec covers this capability).
- Removed: none.
- Unchanged behaviour that must survive: first-owner registration through `/register`; the invitee
  accept flow (`/invite/[invitationId]`, sign in or sign up then accept); exactly one `owner` per
  organization; the TOTP setup gate in `proxy.ts`; the role matrix for real members
  (owner/accountant/assistant reads and writes); password reset and change-email flows; the auth
  audit entries.

## Test plan — reproduce each path, then prove it closed

Integration tests (`*.integration.test.ts`, real Better Auth against the test database) unless
noted.

1. Registration — first user: on an empty instance `sign-up/email` succeeds and the user becomes the
   owner through setup.
2. Registration — closed: on an instance that has a user, `sign-up/email` with no invitation is
   refused (`403`), and no `users` row is written.
3. Registration — valid invitation: `sign-up/email` carrying a pending invitation's id and its exact
   email succeeds; the invitee can then accept.
4. Registration — email without id: `sign-up/email` with an invited email but no invitation id is
   refused. (Proves the email alone cannot pre-empt the account.)
5. Registration — id with the wrong email, a cancelled invitation, and an expired invitation: each
   refused.
6. Organization — HTTP create: a signed-in user's `POST /organization/create` is refused (`404` from
   `disabledPaths`); a server call made with headers is refused (`403`). The database gains no
   organization.
7. Organization — HTTP delete: `POST /organization/delete` is refused; the organization remains.
8. Organization — setup still works: first setup creates exactly one organization with the owner as
   its `owner`, via the system-action path.
9. Roles: `getCurrentRole` returns the correct role for a member of the business organization;
   returns `null` for a user who is not a member (even with an active-organization set, and even if
   a stray second organization exists); `requireRole` turns `null` into `notFound()`, and every
   `getCurrentRole`-based mutation gate returns `{ error }`.
10. Setup race: two first setups driven with interleaved transactions
    (`apps/web/tests/integration/heldTransactions.ts`) leave one settings row, one organization and
    one owner; the loser's retry resolves to the existing organization.
11. API token / MCP: a token whose creator is not a member of the business organization is refused;
    a token follows its creator's current business-organization role.
12. Proxy (`apps/web/__tests__/proxy.test.ts`): a session whose user is not a member of the business
    organization is bounced to `/login`; a member passes.
13. End-to-end (`apps/web/tests/e2e/auth.spec.ts` and the invite flow): the first owner registers
    and completes setup; the invitee accepts via their link; a second anonymous registration attempt
    is refused.

## Open questions

- **Should the first person to reach a fresh instance need a setup code to claim it?** Recommend
  **no**. The install flow already assumes the operator opens the instance and the first visit
  creates the owner (`scripts/host/install.sh`, `docs/operations/INSTALL.md`); the only window is
  between deploy and first registration, which the operator controls. A mandatory code adds operator
  friction and another secret to manage and lose. The alternative — an optional operator-set
  `REMIT_SETUP_CODE` required at first registration — closes the race-to-claim window for an
  instance that is reachable on the public internet before the operator registers. If that matters,
  it fits better as an opt-in on top of this change than as a default, and Hosted/control-plane
  provisioning (`control-plane`) will set first-owner identity itself, so it need not drive this
  decision.
- **How should a closed sign-up carry the invitation?** Recommend extending `POST /sign-up/email`
  with an `invitationId` field that the `before` hook validates (pending, unexpired, email matches),
  keeping one registration endpoint. The alternative is a dedicated accept-and-register endpoint.
  This changes the public sign-up contract, so the owner may want to weigh it; the recommendation is
  the smaller change and keeps the existing invitee UI.
- **Keep inviting an already-registered person?** Recommend **yes**, unchanged: they sign in and
  then accept with the invitation id (the id+email proof still holds). Confirming this keeps the
  current `AcceptInvitationForm` branch for an existing account.

## Gate 1

pending
