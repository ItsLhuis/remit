# Auth Rules

Better Auth owns authentication state: users, accounts, sessions, password hashing and password
changes, password reset tokens, email verification and change-email verification, TOTP secrets,
backup codes, organizations, memberships, active organization state, invitations, and roles.

Runtime application code uses Better Auth APIs, client methods, and helpers for Better Auth-owned
state. It must not directly insert, update, or delete Better Auth tables such as `users`,
`accounts`, `sessions`, `organizations`, `members`, `invitations`, `two_factors`, and
`verifications`.

Direct database access to Better Auth-owned tables is acceptable only for:

- Read-only bootstrap checks when no Better Auth API exists.
- Schema definitions and generated migrations.
- Explicit operational recovery scripts, such as the password reset CLI.

`requireSession` and `requireRole` in `apps/web/lib/auth/session.ts` are the canonical application
authorization helpers. `requireRole` and `getCurrentRole` resolve the caller's role from their
member row in the single business organization, never from the active organization the session
carries, so a caller who made another organization active cannot borrow its role; a non-member
resolves to `null`, which `requireRole` turns into `notFound()`. Resolving a member's role selects
and activates that business organization for the session (so Better Auth team calls that default to
the active organization keep working) — the only active-organization write, and it must never create
or repair a membership.

Organization creation, active organization selection, membership changes, invitations, and role
changes use Better Auth organization APIs. Remit uses one Better Auth organization per instance.

Registration is gated by `apps/web/lib/auth/registrationGate.ts`, wired as
`databaseHooks.user.create.before` in `apps/web/lib/auth/index.ts` (a `before` hook, never `after`,
because without the adapter's `transaction: true` a failed `after` hook leaves the user behind). The
single-row `instance` table is the database-settled single-user guard: a no-invitation sign-up
claims it, and its unique index refuses a second claim, so two simultaneous first registrations
resolve to one user. An `invitationId` on the sign-up body is validated against the `invitations`
table — pending, unexpired, invited address equal to the sign-up address — and is never stored on
the user. This read of the invitation is one of the sanctioned direct reads above: no Better Auth
API serves it before the user exists.

Password reset and password changes use Better Auth email/password APIs. Remit must not create its
own runtime password reset tokens or write credential password hashes directly outside documented
operational recovery scripts.

TOTP setup, verification, recovery-code consumption, and recovery-code regeneration use Better Auth
two-factor APIs. The one exception is `apps/web/lib/auth/totpReconfigure.ts`, the one runtime
writer: inside Better Auth's pipeline and through its adapters it writes only `two_factors.secret`
and its own `totp-reconfigure-<userId>` entry in `verifications`, and it verifies a code only
against that pending secret.

Auth-sensitive routes and actions that write audit metadata use shared request metadata helpers,
including `getIpAddress` from `@/lib/utils`, instead of parsing forwarded headers inline.

Never log passwords, reset tokens, verification tokens, TOTP secrets, backup codes, session tokens,
API keys, or encryption keys.
