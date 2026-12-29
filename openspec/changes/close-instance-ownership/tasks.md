# close-instance-ownership — tasks

Each task is one commit whose body contains `Change: close-instance-ownership, task <n>`. Tick the
box in the same commit. Integration tests run only against the isolated test stack
(`docker-compose.test.yml`, Postgres on 5433); never the development database. A task that adds a
migration applies it to the test database with `pnpm database:test:migrate` before its integration
tests run.

- [x] 1. Add the single-row `instance` table
  - Do: create `apps/web/database/schema/instance.ts` with an `instance` table — `id` uuid primary
    key `defaultRandom`, the `timestamps` helper, and a `singleton` boolean
    `notNull().default(true)` carrying a unique index `uq_instance_singleton` on `singleton` so the
    table holds one row. Export it from `apps/web/database/schema/index.ts`. Declare the table and
    its columns in `apps/web/database/dataClasses/instance.ts` (an internal, non-personal marker: no
    data subject, `freeText: false`; match the nearest non-personal table) and wire it into the
    registry the way the sibling modules are. Run `pnpm database:generate`; never edit the generated
    SQL.
  - Done when: the migration creates `instance` with `uq_instance_singleton`; the data-class
    registry test passes; a second `insert` of `{ singleton: true }` raises a unique violation.
  - Verify: `pnpm database:test:migrate`, then
    `pnpm --filter @remit/web exec vitest run database/__tests__/dataClasses.test.ts` and a new
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts database/__tests__/instanceTable.integration.test.ts`
    (the second insert throws).

- [x] 2. Make the business organization and the settings row singletons
  - Do: add a one-row unique constraint to `apps/web/database/schema/organizations.ts`
    (`uq_single_organization`) and to `apps/web/database/schema/settings.ts` (`uq_single_settings`)
    — a unique index on a constant expression (`(true)`). If Drizzle cannot express an expression
    index, add a hand-written SQL migration whose header states why (`.agents/rules/database.md`,
    "Migrations"). Run `pnpm database:generate`. Search for any test or factory that creates more
    than one organization or settings row within a single test and fix it (the `auth_spike` schema
    tests are unaffected — they use their own schema).
  - Done when: a second `organizations` insert and a second `settings` insert each fail with a
    unique violation; the setup mutations suite still passes.
  - Verify: `pnpm database:test:migrate`, then a new
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts database/__tests__/instanceSingletons.integration.test.ts`
    and
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts features/setup/__tests__/mutations.integration.test.ts`.

- [x] 3. Create the one organization from setup as a system action
  - Do: in `apps/web/features/setup/mutations.ts`, change `createOwnedOrganization` to call
    `auth.api.createOrganization({ body: { name, slug, userId: session.user.id } })` with no
    `headers` (the system-action path), then
    `auth.api.setActiveOrganization({ headers, body: { organizationId } })`. Behaviour is unchanged
    today; this prepares task 4. Update the setup mutations integration test (and its
    `createOrganization` mock expectations) to assert the owner membership is created and the call
    carries `userId` and no headers.
  - Done when: first setup still creates exactly one organization with the caller as `owner`.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts features/setup/__tests__/mutations.integration.test.ts`.

- [x] 4. Close every `/organization/*` route and organization creation and deletion
  - Do: in `apps/web/lib/auth/index.ts`, add to the organization plugin
    `allowUserToCreateOrganization: false` and `disableOrganizationDeletion: true`, and add a
    top-level `disabledPaths` array listing every organization endpoint path the installed plugin
    mounts (`/organization/create`, `/organization/update`, `/organization/delete`,
    `/organization/set-active`, `/organization/get-organization`,
    `/organization/get-full-organization`, `/organization/list`, `/organization/invite-member`,
    `/organization/cancel-invitation`, `/organization/accept-invitation`,
    `/organization/get-invitation`, `/organization/reject-invitation`,
    `/organization/list-invitations`, `/organization/get-active-member`, `/organization/check-slug`,
    `/organization/remove-member`, `/organization/update-member-role`, `/organization/leave`,
    `/organization/list-user-invitations`, `/organization/list-members`,
    `/organization/get-active-member-role`, `/organization/has-permission`). Create
    `openspec/specs/instance-ownership/spec.md` with the five required sections (Status: `draft`),
    the capability paragraph, and the requirements "One organization per instance, created only by
    setup; every `/organization/*` route is closed over HTTP" and "Organizations are never deleted",
    each with scenarios and an `Enforced by:` anchor that exists. Add a guard test that reads the
    installed organization plugin's endpoint paths and asserts every `/organization/*` path is in
    `disabledPaths`, and drives `auth.handler` to confirm create, delete and one read answer `404`
    and a session-bearing `auth.api.createOrganization` throws `403`. Add to
    `.agents/rules/security.md` that every `/organization/*` route is closed over HTTP and the write
    path is the server actions' `auth.api.*` calls.
  - Done when: every `/organization/*` route answers `404` over HTTP; `auth.api.createOrganization`
    with session headers is refused; setup (task 3) still creates the organization; the team server
    actions still invite, change a role and remove a member through `auth.api.*`; the enumeration
    guard passes.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts lib/auth/__tests__/organizationRoutesClosed.integration.test.ts features/setup/__tests__/mutations.integration.test.ts features/team/__tests__/mutations.integration.test.ts`
    and `pnpm --filter @remit/web exec vitest run tests/docs` for the spec, if `tests/docs` is in
    this package (otherwise `pnpm exec vitest run tests/docs` from the root).

- [x] 5. Gate registration and carry the invitation on sign-up
  - Do: in `apps/web/lib/auth/index.ts`, add `databaseHooks.user.create.before`. When the body has
    `invitationId`, read the invitation (`invitations`) and allow only a `pending`, unexpired one
    whose email equals the sign-up email (both lower-cased); otherwise throw
    `APIError("FORBIDDEN", ...)`; never return `invitationId` on the user. When the body has no
    `invitationId`, claim the single `instance` row (`database.insert(instance)`), and on a unique
    violation throw `APIError("FORBIDDEN", ...)` — so a second concurrent first registration is
    refused before any user row is written. Use the `before` hook, not `after`: without the
    adapter's `transaction: true` a failed `after` hook leaves the user behind. In
    `apps/web/features/team/components/AcceptInvitationPage/AcceptInvitationForm.tsx`, pass
    `invitationId: preview.invitationId` to `authClient.signUp.email(...)`; the first-owner
    `RegisterForm` sends none. Where tests create extra (non-bootstrap) users through
    `auth.api.signUpEmail`, switch them to the `makeUser` factory, which inserts directly and does
    not go through the gate. Append to `openspec/specs/instance-ownership/spec.md` the requirement
    "Registration is admitted only for the first owner or a proven invitation" with scenarios (first
    user; a second refused; two at once leaving one user; a valid invitation; a wrong email; an
    expired and a cancelled invitation; an id-less invited email), `Enforced by:` the registration
    integration test. Add the registration gate and the `instance` single-user settlement to
    `.agents/rules/security.md` and `.agents/rules/auth.md`.
  - Done when: every registration scenario in the test plan (items 1–5) holds; the invitee accept
    flow still works; `invitationId` is never stored on the user.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts lib/auth/__tests__/registrationGate.integration.test.ts`
    and the better-auth and auth suites that create users
    (`pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts lib/auth/__tests__ app/api/auth`).

- [x] 6. Resolve roles from the business organization
  - Do: rewrite `getCurrentRole` in `apps/web/lib/auth/session.ts` to resolve the single
    organization (`database.query.organizations.findFirst`) and the caller's member row in it,
    returning its role or `null`, and to set that organization active (the permitted
    select-and-activate, never create or repair) so team `auth.api.*` calls that default to the
    active organization keep working; remove the active-organization-first trust. Change
    `getMemberRole` in `apps/web/features/api/queries.ts` to the same business-organization
    resolution, and `hasMembership` in `apps/web/proxy.ts` to check membership in that organization.
    Append to `openspec/specs/instance-ownership/spec.md` the requirement "A caller's role is the
    business organization's member role" with scenarios (a member resolves to their role; a
    non-member resolves to `null` even with an active organization set and even if a stray second
    organization exists; `requireRole` answers `notFound()`; a mutation gate returns `{ error }`; an
    API token whose creator is not a member is refused). Update the role-resolution wording in
    `.agents/rules/auth.md`.
  - Done when: test-plan items 9, 11 and 13 hold.
  - Verify:
    `pnpm --filter @remit/web exec vitest run lib/auth/__tests__/session.test.ts __tests__/proxy.test.ts`
    and
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts features/api/__tests__`.

- [x] 7. Make the document, attachment and upload routes check the caller's role
  - Do: in `apps/web/app/api/documents/[type]/[id]/route.ts`,
    `apps/web/app/api/attachments/[id]/route.ts` and `apps/web/app/api/upload/[type]/route.ts`,
    after the session check resolve `getCurrentRole({ headers, userId })` and refuse when it is
    `null` — the document and attachment routes with the same `404` shape they already use, the
    upload route with its `401`/`403` shape. Append the scenario "the document, attachment and
    upload routes enforce the business-organization role" to the role requirement in
    `openspec/specs/instance-ownership/spec.md`, `Enforced by:` the route tests. Note in
    `.agents/rules/security.md` ("Files") that these three routes require a business-organization
    membership, not merely a session, because `proxy.ts` leaves `/api/upload/` out of its matcher.
  - Done when: each of the three routes refuses a session whose user has no membership and serves a
    member (test-plan item 12).
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts app/api/documents app/api/attachments app/api/upload`.

- [x] 8. Complete the `instance-ownership` spec and reconcile the rules and architecture map
  - Do: finish `openspec/specs/instance-ownership/spec.md` — the "How it works" flow (registration
    hook, the `instance` claim, the closed organization routes, setup's system action, role
    resolution, the three route guards), the "Decisions" (why the `before` hook and not `after`; why
    `disabledPaths` for every organization route; no setup code), and "Known limits" (the orphan
    `instance` claim on a failed first registration, remedied by reinstall per
    `docs/operations/INSTALL.md`), with every `Enforced by:` anchor existing; keep status `draft`.
    Update `docs/architecture/ARCHITECTURE.md` "Security model and roles" only where a sentence is
    now false (registration gating, the closed organization routes, role from the business
    organization).
  - Done when: `tests/docs` passes and every spec anchor resolves; no architecture sentence
    contradicts the code.
  - Verify: `pnpm exec vitest run tests/docs`.

## Corrections (owner review before finish-change)

- [x] 9. Harden the registration gate (owner points 1-3)
  - Do: in `apps/web/lib/auth/registrationGate.ts`, (1) make `claimInstance` refuse when any user
    exists so a database with users and an empty `instance` table stays closed, the unique index
    still settling the race; (2) add an endpoint `hooks.before` middleware on `/sign-up/email`
    (`refuseClosedRegistration`, wired in `apps/web/lib/auth/index.ts`) that refuses a closed
    instance before Better Auth looks the address up, so a new and an existing address — and an
    invalid invitation id — get the same answer, with the database hook kept as the final guard; (3)
    parse `invitationId` with zod as a uuid so a malformed one answers `INVITATION_INVALID`, not a
    failed query. Extend the spec and the integration test.
  - Done when: a user-plus-empty-marker stays closed; an existing and a new address get the same
    refusal (never `USER_ALREADY_EXISTS`); a malformed invitation id answers `INVITATION_INVALID`.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts lib/auth/__tests__/registrationGate.integration.test.ts`.

- [x] 10. Say in INSTALL.md how to claim the instance (owner point 4)
  - Do: in `docs/operations/INSTALL.md` section 3, say to register right after installing and to
    reinstall if the first visit shows the login page, which the spec's "Known limits" already
    cites.
  - Done when: section 3 states both; `tests/docs` passes.
  - Verify: `pnpm exec prettier --check docs/operations/INSTALL.md` and
    `pnpm exec vitest run tests/docs`.

- [x] 11. Test the closed organization routes with path variants (owner point 5)
  - Do: in `apps/web/lib/auth/__tests__/organizationRoutesClosed.integration.test.ts`, assert a
    closed route is still refused under a trailing slash, a doubled slash, percent-encoding and a
    different case; add the matching spec scenario.
  - Done when: each variant answers `404` and reaches no handler.
  - Verify:
    `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts lib/auth/__tests__/organizationRoutesClosed.integration.test.ts`.

- [x] 12. Add the refused second registration and the invitation flow to the e2e suite (owner
      point 6)
  - Do: in `apps/web/tests/e2e/auth.spec.ts`, add a test that `/register` is refused to the login
    page once an owner exists, and a test that drives an invitee through the invited sign-up,
    acceptance and TOTP enrolment to the dashboard, with
    `apps/web/tests/e2e/support/invitationFixture.ts` seeding the owner's invitation. The owner runs
    the GitHub E2E workflow before finish-change; these specs are not run locally (no local e2e
    stack).
  - Done when: the specs are in the `auth` project and compile; they exercise test-plan items 13-14.
  - Verify: `pnpm lint` and `pnpm typecheck` (Playwright execution runs in CI, not locally).
