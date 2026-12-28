# Security Rules

## Secrets and credentials

Secrets are never logged, never returned in responses, never embedded in toast messages, and never
present in test fixtures committed to the repository. Use the env validator in
`apps/web/lib/config/env.ts` for required secrets and document each one in `.env.example`. The audit
signing key is the one exception: the web process never validates or holds it ("Audit signing key"
below).

Agents must not read `.env` or `.env.*` files except example/template env files such as
`.env.example` and `.env.test.example`.

## Encrypted fields

An encrypted field is declared with the `encryptedColumn()` helper from
`apps/web/database/schema/helpers.ts`, never as a raw `text()` column; the `encryptedColumn(` calls
in `apps/web/database/schema/` are the list of encrypted fields.

## Public token generation and comparison

Every public token on `/i/[token]`, `/p/[token]`, `/c/[token]` and `/s/[token]` is minted by
`mintPublicToken` in `apps/web/lib/publicToken.ts`, the one minter (32 bytes from the platform
CSPRNG, `base64url`); never mint a token inline.

Token comparison uses constant-time equality to prevent timing attacks: compare with
`matchesPublicToken` from the same module, never with `===`. A token miss returns the same response
shape and timing as a "valid token, document archived" case to defeat enumeration.

No attachment is ever reachable through a public token:
`apps/web/app/api/attachments/[id]/route.ts`, the one route that serves an attachment, requires a
session, and proposals and contracts are never attachable (`apps/web/database/schema/attachments.ts`
has no proposal or contract parent column).

The client portal route `/s/[token]` writes no record besides a rate-limit trip audit:
`getClientPortal` in `apps/web/features/clients/publicQueries.ts` only reads.

## Public route indexing

Public token routes always set `X-Robots-Tag: noindex, nofollow` on the HTTP response and include
`<meta name="robots" content="noindex,nofollow">` in the page head.

## Audit logging

Auth-sensitive flows write an audit entry to `audit_logs` before returning. Covered flows: login
success and failure, password change, TOTP setup and reconfiguration, recovery code generation and
consumption, settings changes touching SMTP / Stripe / payment information, data exports, entity
deletions, public token rotations, and backup and restore operations, written by a `remit:*` command
as its `host_cli` actor and by the scheduled backup as the `system` actor `backup.run.sweep`.

One writer builds every entry: `apps/web/lib/audit`. `writeAuditEntry(executor, event, input)`
inserts through the transaction it is given and throws, so the entry commits or rolls back with the
write it records; `writeAuditEntryBestEffort(event, input)` logs a failed insert and counts it on
`remit_audit_write_failures_total` (`apps/web/lib/audit/writeAuditEntry.ts`). Both build the row
with `buildAuditRow` (`apps/web/lib/audit/row.ts`), which a `remit:*` command also uses through
`apps/web/lib/audit/drizzleInsert.ts` or `apps/web/lib/audit/postgresInsert.ts`. No other file
inserts into `audit_logs` (`apps/web/lib/audit/__tests__/singleWriter.test.ts`).

An entry names its principal with an actor from the union in `apps/web/lib/audit/actor.ts` (`user`,
`api_token`, `system`, `public_link`, `anonymous`, `host_cli`), never with a bare user id, and never
with a credential: a session by its row id, a public link by the row that holds its token, a team
invitation by the SHA-256 of its id. Its metadata is the event's entry in `AuditEventMap`
(`apps/web/lib/audit/events.ts`): ids, counts, flags and closed values, never an email, a name, a
file name or typed text, checked at write by `parseAuditMetadata`
(`apps/web/lib/audit/metadata.ts`). A detail about a person stays on the record it belongs to, such
as `proposals.responded_by_email`: `audit_logs` is insert-only and sealed into a hash chain
([database.md](database.md), "Insert-only tables"), so a value in it could never be erased. A writer
that passes a new `targetEntityType` adds it to the target map in
`apps/web/database/dataClasses/auditLogs.ts`, with the table its id points at, or `null` when it
names no row.

A sign-in is audited by the stage it reaches: `auth.login.password_verified` when the password
checks out, `auth.login.succeeded` only when a session is established, and `auth.login.failed` with
the stage (`password` or `second_factor`) in its metadata. Regenerating recovery codes writes
`auth.backup_codes.regenerated`. `apps/web/lib/auth/authAudit.ts` writes them inside Better Auth, so
`auth.api.*` callers are covered; the route writes none of them.

The auth pipeline (`apps/web/lib/auth/authAudit.ts`, `apps/web/lib/auth/totpReconfigure.ts`,
`apps/web/app/api/auth/[...all]/route.ts`) and every rate-limit trip (`writeRateLimitTripAudit` in
`apps/web/lib/audit/index.ts`) write through `writeAuditEntryBestEffort`, so a failed insert never
fails the request it records. Before a session exists the actor is `anonymous` and the claimed
account, when it resolves, is the `user` target; with a session the actor is that `user`, with the
session's row id (never its token), its role keys and, on a sign-in, the method. No entry carries an
email: an unknown email leaves no target and nothing about the claimed identity. A trip is
`anonymous` unless the limit is keyed on an authenticated API token, which is the actor
(`apps/web/lib/auth/auditContext.ts` builds the actor and target).

Actions and routes that write audit metadata must use shared request metadata helpers. Do not parse
`x-forwarded-for` or `x-real-ip` inline.

```ts
import { getIpAddress } from "@/lib/utils"

const ipAddress = getIpAddress(requestHeaders)
const userAgent = requestHeaders.get("user-agent")
```

If IP address and user-agent extraction repeat together across several files, extract a shared
request audit metadata helper under `apps/web/lib/utils/request.ts`.

## Audit signing key

The Ed25519 key that signs the audit chain's checkpoints is a file, never an environment value:
`loadAuditSigningKey` (`apps/web/lib/auditChain/signingKey.ts`) reads the base64 seed from the file
`REMIT_AUDIT_SIGNING_KEY_FILE` names, and `apps/web/lib/config/envSchema.ts` declares neither the
key nor that variable (`apps/web/lib/config/__tests__/envSchema.test.ts`). Only
`apps/web/features/auditChain/jobs.ts`, `apps/web/features/auditChain/server.ts` and
`apps/web/scripts/` may import the loader (`signingKeyBoundary` in `eslint.config.mjs`, tested by
`apps/web/lib/auditChain/__tests__/signingKeyBoundary.test.ts`).

Under Docker Compose only `worker` holds the key, as a file secret; `app` gets no secret. The anchor
directory `REMIT_AUDIT_DIR` is a host directory of its own, never inside `REMIT_DATA_DIR`, mounted
writable into `worker` and read-only into `app` at `/app/audit` (`docker-compose.yml`,
`tests/docs/packaging.test.ts`). The key file lives outside `REMIT_DATA_DIR` and `REMIT_AUDIT_DIR`,
which `app` mounts; `scripts/host/_create-audit-signing-key.sh` refuses a layout that breaks either
rule (`scripts/host/__tests__/createAuditSigningKey.test.ts`). The signing commands, `remit:backup`,
`remit:restore` and `remit:audit`, run in the worker as
`docker compose exec -w /app/apps/web worker pnpm remit:<command>`. One that needs the key and finds
none refuses, naming that worker command; `remit:audit verify` still verifies and only takes no
checkpoint. Only `remit:audit rotate-key` replaces the key file.

## Rate limiting

No endpoint that handles authentication or processes a public token ships without a rate limit.
Sign-in, sign-up and password reset requests take theirs from `rateLimit.customRules` in
`apps/web/lib/auth/index.ts`, the Better Auth two-factor plugin limits `/two-factor/` routes
(recovery code redemption included, `/two-factor/disable` excepted because it is refused before the
limiter) to 3 per 10 seconds, and every other Better Auth route takes the default there;
`apps/web/proxy.ts` limits every public token route, and a route module adds a tighter limit where
it needs one (`apps/web/app/(public)/s/[token]/page.tsx`).

## Cookie settings

Cookies set anywhere in the codebase use `httpOnly: true`, `secure: true` in production, and
`sameSite: "lax"` for session cookies.

## Two-factor authentication

TOTP can never be disabled, for any role: no Remit surface offers it, and
`apps/web/app/api/auth/[...all]/route.ts` answers Better Auth's `POST /api/auth/two-factor/disable`
with `403` before its handler, audited as `auth.totp.disable_refused`, one entry per instance per
window.

A reconfigured factor takes effect only when a code from it verifies. Until then the current
authenticator and recovery codes stay valid: for a user with a verified factor,
`apps/web/lib/auth/totpReconfigure.ts` answers `enable` by holding the new secret as pending and
swaps it into the factor on a session's `verify-totp`. Better Auth's own `enable` replaces the
factor with an unproven secret and must never run for such a user.

`auth.totp.reconfigured` is written once per change of factor, by the same plugin on the swap and by
a database hook when a first factor verifies; `auth.totp.reconfigure_started` when `enable` holds a
pending secret. The route writes neither, and no sign-in writes a TOTP entry.

## Registration

Registration is closed. `apps/web/lib/auth/registrationGate.ts` runs as
`databaseHooks.user.create.before` in `apps/web/lib/auth/index.ts` and admits a sign-up two ways
only: the first owner, who claims the single-row `instance` table
(`apps/web/database/schema/instance.ts`); or an invitee whose sign-up carries an `invitationId`
proving a pending, unexpired invitation to the sign-up's own address. The invitation id and the
address together are the proof — the invited address alone is never enough, or a stranger could
pre-empt an invitee's account. Anything else is refused with `403` (`REGISTRATION_CLOSED` for a
closed bootstrap, `INVITATION_INVALID` for a bad invitation) before any `users` row is written. Two
simultaneous first registrations are settled by the `instance` unique index, not by the hook's read:
the loser's claim is refused and its user is never created. The gate runs in the `before` hook,
never `after`, because without the drizzle adapter's `transaction: true` a failed `after` hook would
leave the user behind. `invitationId` is validated and never stored (the `users` table has no such
column). Enforced by `apps/web/lib/auth/__tests__/registrationGate.integration.test.ts`.

## Organization routes

Every `/organization/*` route is closed over HTTP: `apps/web/lib/auth/index.ts` lists each
organization endpoint the plugin mounts in the top-level `disabledPaths`, so the router answers
`404` before the handler. Organization creation is refused for any session
(`allowUserToCreateOrganization: false`) and happens only as setup's server-side system action
(`auth.api.createOrganization` with `body.userId` and no session headers); deletion is disabled
(`disableOrganizationDeletion: true`). The write path for team membership is the server actions'
`auth.api.*` calls in `apps/web/features/team/mutations.ts`, which run server-side and bypass
`disabledPaths`, so they keep working while the HTTP routes stay closed. A guard test
(`apps/web/lib/auth/__tests__/organizationRoutesClosed.integration.test.ts`) enumerates the
installed plugin's organization endpoints and fails if one is missing from `disabledPaths`.

## Files

The three file routes — `apps/web/app/api/documents/[type]/[id]/route.ts`,
`apps/web/app/api/attachments/[id]/route.ts` and `apps/web/app/api/upload/[type]/route.ts` — require
a business-organization membership, not merely a session: each resolves `getCurrentRole` after its
session check and refuses a session whose user is not a member. The document and attachment routes
refuse with the same `404` a missing record returns, so a non-member cannot tell membership from a
missing record; the upload route refuses with `403`. The check is at the route because `proxy.ts`
leaves `/api/upload/` out of its matcher (a request the proxy handles has its body buffered and cut
off at ten megabytes, which an attachment exceeds), so nothing upstream gates that route by
membership. Any role (`owner`, `accountant`, `assistant`) is served; only a non-member is refused.

## Outbound traffic

No telemetry, analytics or update check leaves the instance unless the operator configures it; error
reports leave only when the operator sets `SENTRY_DSN` (`apps/web/lib/errorTracking/reporter.ts`).

## Proxy and routing state

The proxy logic in `apps/web/proxy.ts` derives authentication and onboarding state exclusively from
the database and the session. Routing state is never stored in cookies. Adding a cookie to control
which route a user is directed to is a violation of this rule; extend the DB-derived state machine
instead. The state machine is listed in `docs/architecture/ARCHITECTURE.md` ("Request flow") and is
the guard order in `apps/web/proxy.ts`, tested in `apps/web/__tests__/proxy.test.ts`.

## Comments

Security code is where a reader most often "simplifies" something load-bearing. Say why a comparison
is constant-time, why a miss and a revoked token return the same shape and timing, why the rate
limit keys on what it keys on, and why a request or response is cloned before being consumed. Each
reads as redundant until it is removed. See [comments.md](comments.md) ("Where comments belong").
