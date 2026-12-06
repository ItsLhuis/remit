# Security Rules

## Secrets and credentials

Secrets are never logged, never returned in responses, never embedded in toast messages, and never
present in test fixtures committed to the repository. Use the env validator in
`apps/web/lib/config/env.ts` for required secrets and document each one in `.env.example`.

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

Auth-sensitive flows write an audit log entry to `audit_log` before returning. Covered flows: login
success and failure, password change, TOTP setup and reconfiguration, recovery code generation and
consumption, settings changes touching SMTP / Stripe / payment information, data exports, entity
deletions, public token rotations, and backup and restore operations written by the CLI scripts with
`actorUserId: null`.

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

Required fields per entry: `actorUserId` (or `null` for pre-auth events), `targetEntityType`,
`targetEntityId`, `metadata` (JSONB with relevant context), `ipAddress`, `userAgent`. The
`audit_log` table is insert-only; no UPDATE or DELETE operations ever exist for it. A writer that
passes a new `targetEntityType` adds it to the target map in
`apps/web/database/dataClasses/auditLogs.ts`, with the table its id points at, or `null` when it
names no row.

Actions and routes that write audit metadata must use shared request metadata helpers. Do not parse
`x-forwarded-for` or `x-real-ip` inline.

```ts
import { getIpAddress } from "@/lib/utils"

const ipAddress = getIpAddress(requestHeaders)
const userAgent = requestHeaders.get("user-agent")
```

If IP address and user-agent extraction repeat together across several files, extract a shared
request audit metadata helper under `apps/web/lib/utils/request.ts`.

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
