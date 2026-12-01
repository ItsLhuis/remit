# spike-better-auth

## Product position

Remit keeps Better Auth (FR4) on the condition that the installed version proves what the identity
roadmap needs before Layer 0 is built on it (R9-1). The roadmap needs a second identity population
for client and supplier contacts that never mixes with the workforce, enterprise single sign-on
(OIDC and SAML) and directory provisioning (SCIM) for customer IT teams, passkeys that count as a
factor, a record of how each session signed in for the MFA policy, and an OAuth and MCP
authorization server for third-party apps and assistants (R11-5, GAP-31). Research read these
features in 1.7.18 source; Remit installs 1.7.25, and the plugin APIs are version-sensitive (the
Context7 index serves only 1.7.15). Owner, operators and every later identity change gain a yes or
no per capability on the exact installed version, kept as integration tests that fail when a Better
Auth upgrade breaks one of them. Two failures have a named consequence: if two-instance isolation or
SCIM role projection fails, R9's ranked fallback applies (Ory Polis as a sidecar beside Better
Auth).

## Scope

- In: seven proofs, each an integration test against the test Postgres that stays as an upgrade
  guard, with its verdict (passed, failed or partial) and evidence recorded in the change:
  1. **Two-instance isolation.** A workforce instance and an external-contact instance in one
     process. The contact instance has its own base path (`/api/portal-auth`), cookie prefix
     (`remit_portal`) and tables (`portal_*`), signs in by email OTP and by magic link, and offers
     TOTP and a passkey as optional factors. Proven: each instance reads and writes only its own
     tables; a session cookie of one is refused by the other, with distinct secrets and with a
     shared secret; the same email address is two unrelated users; an endpoint mounted on one
     instance does not answer under the other's base path.
  2. **OIDC SSO** on the workforce instance against a mock IdP served through MSW: provider
     registration at instance level (R9-8), authorization code with state and PKCE, ID token
     signature and audience checks (a token signed with another key is refused), user creation and
     account linking, and a Remit `provisionUser` callback that maps an IdP groups claim to a Remit
     role.
  3. **SAML 2.0 SSO** on the workforce instance against a mock IdP built with `samlify`: a signed
     response posted to the ACS endpoint creates a session; an unsigned response, one signed by
     another certificate and one for another audience are refused; a replayed response is refused if
     the plugin claims replay protection.
  4. **SCIM 2.0 role projection and deactivation.** A managed connection with a bearer credential;
     users and groups pushed over the SCIM endpoints; `projection.roles` maps group membership to
     Remit roles and `projection.reconcileUser` writes them through Remit callbacks into a
     test-owned grant table; leaving a group revokes the grant; `active: false` reaches the callback
     and deletes the user's sessions; a throwing callback rolls the SCIM request back.
  5. **Passkeys with user verification required** on both instances: registration and authentication
     options carry `userVerification: "required"`; an assertion from a software authenticator with
     the UV flag cleared is refused and one with UV set signs in.
  6. **`auth_method` stamp.** A sign-in hook writes the method on the session row at creation for
     every path the two instances offer (password, password with TOTP, password with a backup code,
     passkey, OIDC, SAML, email OTP, magic link); a client cannot set or change it.
  7. **`oauth-provider`, `mcp` and `cimd` on the workforce instance only** (GAP-31): authorization
     code with PKCE yields an access token whose audience is the MCP resource; the RFC 9728
     protected-resource metadata is served; a CIMD client is resolved through an injected transport
     with no real network; `client_credentials` works only within an administrator-set scope
     ceiling; the contact instance exposes none of these endpoints.
- In: the six plugins and the test-only libraries the mock IdPs and the software authenticator need,
  as `devDependencies` of `apps/web` (open question 2).
- In: each failed or partial proof becomes a gap in `openspec/backlog.md`; a failure of proof 1 or 4
  names the Polis sidecar fallback as its consequence. GAP-31 closes if proof 7 passes.
- Out: any UI, page, route handler or product feature; any change to `apps/web/lib/auth/index.ts` or
  the production auth configuration; any Drizzle schema or migration (open question 1); the MFA
  policy and its enforcement (`mfa-policy`); the role catalog and scoped assignments
  (`authorization-catalog`); the client portal itself; conformance against real Entra, Okta or
  Google Workspace tenants; an upgrade beyond 1.7.25; replacing Remit's API tokens or the current
  `/api/mcp` authentication.

## Capabilities touched

- None. The change adds upgrade-guard tests and test-only dependencies; no behaviour a user or
  operator can observe changes. `authentication-audit` and `two-factor-authentication`
  (`openspec/specs/authentication-audit/spec.md`,
  `openspec/specs/two-factor-authentication/spec.md`) are read for context only.

## Spec impact

- Added: none.
- Modified: none.
- Removed: none.
- Unchanged behaviour that must survive: the production Better Auth instance, its tables, routes,
  cookies, audit entries and rate limits; `pnpm test:integration` keeps truncating only the `public`
  schema.

## Open questions

1. **Where do the spike's auth tables live?** The proofs need tables Remit does not have (SSO
   providers, SCIM connections and sources, passkeys, OAuth clients and tokens, JWKS, CIMD cache,
   the `portal_*` set, an `auth_method` session field).
   - (a) A dedicated Postgres schema `auth_spike`, created when a suite starts and dropped when it
     ends. The tables are derived at runtime from Better Auth's own table definitions for the exact
     plugin options under test, and both instances use the Drizzle adapter that production uses. No
     Drizzle schema file, no migration, and `public` is never touched. A snapshot of the derived
     table and field list (pure-function output) fails the guard when an upgrade changes what a
     plugin stores, which is the moment Remit would need a migration.
   - (b) Add the tables to `apps/web/database/schema` with a generated migration now.
   - (c) Better Auth's Kysely migrator on its own `pg` connection (adds the `pg` driver and tests a
     different adapter than production).
   - Recommended: (a). It proves the plugins on the production adapter without a one-way schema
     change before the adopting changes (`mfa-policy`, `authorization-catalog`, the portal) decide
     column names and data classes.
2. **Which dependencies may the spike add?** Recommended: `devDependencies` of `apps/web` only:
   `@better-auth/sso`, `@better-auth/scim`, `@better-auth/passkey`, `@better-auth/oauth-provider`,
   `@better-auth/mcp` and `@better-auth/cimd` pinned exactly to `1.7.25` (they peer on
   `better-auth ^1.7.25` and must move in lockstep with it); `msw` for the OIDC IdP on the wire (the
   testing rule's HTTP mocking tool); `jose` to sign the mock IdP's tokens; `samlify` for the mock
   SAML IdP; `@simplewebauthn/server` for the software authenticator's CBOR and COSE encoding;
   `@peculiar/x509` to generate the SAML signing certificates at test time, so no key is committed.
   All MIT. An adopting change moves a plugin to `dependencies`.
3. **Which `auth_method` values does the stamp use?** Recommended: one text value per sign-in path,
   `password`, `password_totp`, `password_backup_code`, `passkey`, `sso_oidc`, `sso_saml`,
   `email_otp`, `magic_link`, from which RFC 8176 `amr` values can be derived later. The alternative
   is to store an `amr` array directly (`["pwd", "otp"]`), which fits token claims but loses the SSO
   protocol. The final vocabulary is fixed by `mfa-policy`; the spike proves the mechanism.
4. **What happens to a proof that fails?** Recommended: the spike runs every proof regardless. A
   failed or partial proof stays committed as `test.fails` with its gap id in the test name, so the
   suite passes today and turns red when an upgrade fixes the behaviour; the evidence goes in the
   task; a gap is opened; Better Auth is never patched or worked around inside the spike.
5. **Where do the verdicts live once the change closes?** Recommended: the tests themselves, the
   verdicts and evidence in this change's `tasks.md` (recoverable from git after the folder is
   removed), the gaps in `openspec/backlog.md`, and one paragraph in
   `docs/architecture/ARCHITECTURE.md` under Authentication naming the guard suite and the version
   it guards. No capability spec, because no user-observable behaviour exists yet.

## Gate 1

pending
