# data-class-registry — tasks

Each task is one commit whose body contains `Change: data-class-registry, task <n>`. Tick the box in
the same commit. A ticked box is a claim; `next-step` checks it against `git log`.

No `design.md`: the change has no UI and touches one capability. The registry shape below is the
technical approach; the reviewer of task 1 challenges it.

## Shared decisions for every task

- **Where.** `apps/web/database/dataClasses/`: `types.ts` (the vocabulary), one module per schema
  file under `apps/web/database/schema/` (same base name, e.g. `invoices.ts`), and `index.ts`
  exporting the registry keyed by SQL table name. Columns are keyed by Drizzle property name, as the
  export manifest does, and each table's entry is typed against its table with `import type`
  (`keyof (typeof invoices)["_"]["columns"]`), so `pnpm typecheck` already rejects a missing or
  misspelt column. No runtime import of `@/database/schema`: the registry loads without the env
  module, so a later consumer in the worker or a script reads it without a database environment.
- **Vocabulary** (`types.ts`).
  - Twenty lifecycle classes: the R12-1 list without `file` (decision 3) plus the five of decision 1
    — `fiscalDocument`, `ledger`, `supportingVoucher`, `correspondence`, `contractEvidence`,
    `partyMaster`, `contactPoint`, `prospect`, `candidate`, `hr`, `consentEvidence`, `suppression`,
    `operationalLog`, `securityLog`, `audit`, `credential`, `configuration`, `principal`,
    `workRecord`, `quote`.
  - Sensitivity `normal | personal | sensitive | secret`.
  - A table declares `class`, `subject`, an optional `states` rule
    (`{ column, classes: { <enum value>: <class> } }`) and `columns`. `class` is a class,
    `{ fromParent: [foreign-key properties] }` or `{ fromReferencingColumn: true }`; `subject` is a
    subject link or one of the same two inherited forms (A4).
  - Every column declares `sensitivity` and `freeText` explicitly (decision 4); `class` and
    `subject` appear only as overrides (decision 2). A column that holds an object-storage key
    carries `storage: "file"` (decision 3).
  - A column that references an upload with no foreign key behind it carries `uploadReference` (A5):
    `"storageKey"` when it holds the upload's `path` (it also carries `storage: "file"`), or
    `"blockUploadIds"` when it is a block tree whose image blocks carry an `uploadId`. The upload's
    class and subject then resolve from that column, as from a foreign key into `uploads.id`.
- **Subject links** (decisions 5 and 11, A1, A4, A6):
  `{ kind: "party" | "principal", path: [foreign-key properties] }` (an empty path means the row is
  itself a subject root), `{ kinds: ["party" | "principal", ...], byValue: [columns] }` (the kinds
  the value may identify), `{ polymorphic: { typeColumn, idColumn, targets: { <type value>:
  <table> | null } } }` (the kind is that of the target table's subject; `null` names no table, and
  such a target has no subject), `{ kind: "none" }`, `{ kind: "indirect" }`, and the inherited
  forms `{ fromParent: [...] }` and `{ fromReferencingColumn: true }`. Subject roots today:
  `party` → `clients`, `client_contacts`, `leads`; `principal` → `users`.
- **Which test project.** Importing `@/database/schema` loads `apps/web/lib/config/env.ts`, which
  exits the process when the environment is unset; `apps/web/database/schema/helpers.ts` reads
  `env.REMIT_ENCRYPTION_KEY` at load and nothing else in the schema reads the env. The export
  manifest test answers this by running in the integration project, but that project's setup
  truncates every table before each test, so it needs the test Postgres running, and `pnpm test`,
  `pnpm check` and `vitest related` never run it. The registry test is the one contributors must hit
  at the schema change, so it runs in the web `node` unit project instead:
  `apps/web/database/__tests__/dataClasses.test.ts`, with `"database/**/__tests__/**"` added to
  `nodeTests` in `apps/web/vitest.config.ts` (the existing `*.integration.test.ts` files there stay
  in the integration project through both projects' excludes), and a
  `vi.mock("@/lib/config/env", ...)` whose `env` returns `REMIT_ENCRYPTION_KEY` (32 zero bytes,
  base64) and throws on any other key (A14), with a comment saying why. If the schema later reads
  another env value at load, the test fails on import, loudly; a test case proves the mock throws on
  an unexpected key.
- **Comments.** A registry module carries no group-label comments; a comment stays only where it
  explains a non-obvious choice, such as why a column's class or sensitivity differs from what its
  name suggests (`.agents/rules/comments.md`, A15).
- **Checks are functions.** Each check takes the registry, the schema tables and the
  encrypted-column list (`getEncryptedColumns()` from `@/database/schema/helpers`, which returns SQL
  table and column names) as arguments, so a fixture can supply any of the three and prove the check
  fails.
- **Unchanged.** No file under `apps/web/features/dataExport/services/`,
  `apps/web/scripts/core/domainData/`, `apps/web/database/schema/`, `apps/web/lib/storage/` or
  `apps/web/drizzle/` changes in any task.
- **Changelog.** The registry reaches no instance, so no `CHANGELOG.md` entry. A pull request that
  carries it needs the `no-changelog` label, because `apps/web/database/` is a shipped root of the
  changelog gate.
- **Assignments.** The appendix names every column of every table with its assignment (A9). An
  implementer follows the appendix and stops to ask when the schema disagrees with it.

## Known limits

Task 4 writes these into the spec's Known limits; none of them is code in this change.

- Custom fields are not covered; `custom-fields` extends the registry (decision 7).
- Per-row resolution of `fromParent`, `fromReferencingColumn`, `states`, polymorphic and by-value
  subjects belongs to the consumers, none of which exist yet.
- A draft invoice or draft contract is `workRecord` (decision 9), yet a draft invoice already claims
  its number (GAP-12) until `issuance-series`.
- The Portuguese customer-facing quote is a fiscal document only once `legal-entities` gives the
  registry an entity regime.
- Subject roots are today's tables (`clients`, `client_contacts`, `leads`, `users`) until `parties`
  re-points the paths (decision 5).
- `verifications` is `indirect`: Better Auth encodes the identifier per flow.
- A name column never identifies a subject by value on its own (`email_logs.recipient_name`,
  `contract_signatures.signer_name`); a consumer matches on the email column (A10).
- Nothing tests that the registry's upload references without a foreign key (A5) agree with
  `readUploadReferences` in `apps/web/lib/storage/objectDeletions.ts`.
- `audit_logs.target_entity_type` is text, so the test cannot prove the polymorphic target list
  complete (A6); a writer that passes a new value is caught only by review.
- Sensitivity does not imply encryption: the test requires every encrypted column to be `sensitive`
  or `secret` (A8), not the reverse; `leads.notes` is `sensitive` and stored in plaintext (GAP-26).
- Audit metadata carries emails, names, file names and free text, against C12-3 (A7); task 4
  registers the gap.

## Tasks

- [x] 1. Registry vocabulary, checks, and the instance and access tables
  - Do: create `apps/web/database/dataClasses/types.ts` and `index.ts` as above; classify
    `accounts`, `sessions`, `two_factors`, `verifications`, `users` (`auth.ts`), `organizations`,
    `members`, `invitations`, `api_tokens`, `webhook_endpoints`, `webhook_deliveries`, `settings`,
    `tax_rates` and `templates` per the appendix; move the `nodeTests` entry and write
    `apps/web/database/__tests__/dataClasses.test.ts`, which for every declared table checks:
    - the table exists in `@/database/schema` and its column keys equal the schema's;
    - every `fromParent` property, in `class` or in `subject`, is a foreign key of the table (read
      with `getTableConfig`) whose target table is declared;
    - every subject path walks declared Drizzle foreign keys hop by hop and ends at a root of its
      kind, and an empty path appears only on a root;
    - every `byValue`, `typeColumn`, `idColumn` and `states.column` exists, and a `byValue` names at
      least one kind;
    - a `typeColumn` or `states.column` that is a Postgres enum maps every enum value;
    - every non-null polymorphic target is a schema table;
    - a `storageKey` upload reference is a text column that also carries `storage: "file"`, and a
      `blockUploadIds` upload reference is a `jsonb` column;
    - every column of sensitivity `secret` resolves to class `credential` (A3);
    - every column `getEncryptedColumns()` returns (mapped from its SQL names to the Drizzle
      property through `getTableConfig`) is declared `sensitive` or `secret` (A8);
    - for both export scopes, no column that `getExportTables(scope)` includes (imported from
      `@/features/dataExport/services`) resolves to class `credential` or sensitivity `secret`.

    Each check has a failing case proven by a fixture in the same test file, not only by today's
    data.

  - Done when: the fourteen tables are declared, the test passes in the `node` project, and fixtures
    with a `secret` non-credential column, a dangling path hop, a `subject.fromParent` property that
    is not a foreign key, an unmapped enum value, a `storageKey` reference without `storage: "file"`
    and an encrypted column declared `normal` each make their check fail.
  - Verify: `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`,
    `pnpm typecheck`, `pnpm lint`
  - Follow-up (task 1 review, A11, A12, A14, A15), one commit with the task 1 `Change:` line:
    declare `webhook_deliveries.payload` `normal` with a comment naming the allowlist in
    `apps/web/features/webhooks/services/payload.ts`, and `webhook_deliveries.attempts` with the
    table default; make the env mock throw on any key other than `REMIT_ENCRYPTION_KEY`, with a test
    case proving it; remove the group-label comments of `apps/web/database/dataClasses/settings.ts`.
    Same Verify as task 1.

- [x] 2. Parties, prospects and documents
  - Do: classify `clients`, `client_contacts`, `leads`, `proposals`, `proposal_otps`, `contracts`,
    `contract_signatures`, `invoices`, `credit_notes`, `line_items`, `payments`, `expenses`,
    `recurring_invoices` and `email_logs` per the appendix, including the `states` rules on
    `proposals`, `contracts` and `invoices` (drafts per decision 9), the `fromParent` class and
    subject of `line_items` (A4), the A1 `byValue` subjects, the `email_logs` polymorphic subject,
    and the `contracts.blocks` upload reference (A5).
  - Done when: the twenty-eight tables declared so far pass every check of task 1.
  - Verify: `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`,
    `pnpm typecheck`, `pnpm lint`
  - Follow-up (task 2 review, A17), one commit with the task 2 `Change:` line: declare
    `leads.source` `personal`, free text, and `client_contacts.role` `normal`, free text, in the
    registry and in this appendix, and record A17 in `proposal.md` after A16; name the column
    `settings.businessName` in the comment of `apps/web/database/dataClasses/contractSignatures.ts`
    and in A16. Same Verify as task 2.

- [x] 3. Work, logs and files, and the completeness check
  - Do: classify `projects`, `tasks`, `time_entries`, `attachments`, `uploads`, `activity_logs`,
    `audit_logs`, `data_exports`, `report_exports` and `object_deletions` per the appendix. Before
    declaring the `audit_logs` targets, search every writer again (`writeAudit` call sites, direct
    `insert(auditLogs)` calls, raw SQL inserts into `audit_logs` such as
    `apps/web/scripts/core/keyRotation/audit.ts`, and values passed dynamically) and stop to ask if
    the values differ from the appendix's 27. Add the completeness checks: every table exported by
    `@/database/schema` is declared, no declared table is missing from the schema, `uploads`
    declares both class and subject `{ fromReferencingColumn: true }`, and every foreign key into
    `uploads.id` comes from a declared column of a table whose class is not
    `{ fromReferencingColumn: true }`.
  - Done when: all 38 tables and 543 columns are declared, and the test fails when a table is
    removed from the registry or a fixture schema table is added without one.
  - Verify: `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`,
    `pnpm typecheck`, `pnpm lint`, `pnpm test`

- [x] 4. Spec, guidance and the audit metadata gap
  - Do: write `openspec/specs/data-classification/spec.md` with the `write-spec` skill: the
    requirements "Every column declares a data class, a sensitivity, a free-text flag and a subject
    link", "A secret column is a credential", "An encrypted column is sensitive or secret" and "A
    credential or secret column never travels in an export", each anchored on the test; Known
    limits: every item of the Known limits section above. Register in the Gaps table of
    `openspec/backlog.md`, under the next free id (GAP-88 today) with owner `audit-principal-shape`:
    audit metadata carries file names (`attachment.added`, `attachment.removed`) and emails (failed
    sign-in in `apps/web/lib/auth/authAudit.ts`, `auth.password_reset.email_requested`, team
    invitation events), against C12-3. Register beside it, under the next id (GAP-89 today), with
    owner `proposal-revisions`: proposal views are never recorded, since nothing writes
    `proposals.first_viewed_at`, `last_viewed_at` or `view_count` (invoices record theirs in
    `apps/web/features/invoices/publicView.ts`), so the dashboard and the proposal detail page
    always show 0 views. Add to `.agents/rules/database.md` that a schema change declares every new
    table and column in `apps/web/database/dataClasses/`, and to
    `docs/architecture/ARCHITECTURE.md`, beside the export manifest and domain inventory duties, the
    registry and its test.
  - Done when: the spec states what the registry and its test enforce, both gaps are registered, and
    both guidance files name the duty.
  - Verify: `pnpm exec vitest run --project repository`, `pnpm format:check`, `pnpm lint`
  - Follow-up (task 4 review), one commit with the task 4 `Change:` line: word the secret-column and
    export scenarios of the spec by the class a column resolves to (its own class, or else its
    table's default class and each state's class); add `contract.signed` to GAP-88 and to A7; reword
    GAP-89 to say only `remit:seed-demo` sets `proposals.view_count` and the dashboard flags an
    unviewed proposal rather than showing a count; register the spec's unnumbered Known limits as
    GAP-90 to GAP-97 and prefix each bullet with its id; state the spec intro in the present; limit
    the one-module-per-schema-file claim to files that define tables; describe `indirect` as any
    value that may name anyone. Same Verify as task 4.
  - Follow-up (task 4 re-review), one commit with the task 4 `Change:` line: list in GAP-88, A7 and
    the spec's GAP-88 bullet every audit event whose metadata carries a person's data, from every
    writer of `audit_logs`: add `proposal.accepted` and `proposal.rejected` (respondent email),
    `auth.password_reset.cli_issued` (email and name), `contract.terminated` (termination reason)
    and `expense.exported` (search filter). Same Verify as task 4.
  - Follow-up (task 4 third review, A18), one commit with the task 4 `Change:` line: declare
    `audit_logs.metadata` free text in `apps/web/database/dataClasses/auditLogs.ts`, with a comment
    naming the emails, names, file names and typed text that events record there, and in this
    appendix; record A18 in `proposal.md` after A17; word the audit metadata Known limit above as
    emails, names, file names and free text. Verify:
    `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`, `pnpm typecheck`, plus
    the task 4 Verify.
  - Follow-up (task 4 final review, A19), one commit with the task 4 `Change:` line: declare
    `activity_logs.message_args` free text in `apps/web/database/dataClasses/activityLogs.ts`, with
    a comment naming the contract title that `contract.signed` copies there, and in this appendix;
    record A19 in `proposal.md` after A18. Verify:
    `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`, `pnpm typecheck`, plus
    the task 4 Verify.

- [x] 5. Goal-backward review findings
  - Do, in `openspec/specs/data-classification/spec.md` with the `write-spec` skill:
    - add a Decision for decision 1: the class list extends R12-1 with `credential`,
      `configuration`, `principal`, `workRecord` and `quote`, and recipient view tracking is
      `operationalLog`; rejected: the R12-1 list as it stands, under which columns had no class;
    - add a Decision for decision 6 and A2: `email_logs` is `correspondence`, and
      `invoices.last_reminder_sent_at` stays with the invoice; rejected: `operationalLog`;
    - state in How it works that a `null` polymorphic target names no table and such a row has no
      subject;
    - narrow the GAP-26 Known limit to `leads.notes`, and register the general limit (sensitivity
      does not imply encryption: `settings.paymentBankName` and `settings.paymentInstructions` are
      `sensitive` and stored in plaintext) under the next free gap id, owner `accepted`, with its
      own Known limit bullet.

    In `apps/web/database/__tests__/dataClasses.test.ts`, add a fixture that makes a column whose
    class comes from another row (`line_items.description`) `secret`, and expect
    `line_items.description: secret but not a credential`.

    In `openspec/backlog.md`, register three gaps owned by `owner`, under the next free ids:
    - the audit sections of `.agents/rules/actions.md` and `.agents/rules/security.md` do not say
      that a writer passing a new `targetEntityType` adds it to the target map in
      `apps/web/database/dataClasses/auditLogs.ts`;
    - the "Data classes" section of `.agents/rules/database.md` does not name `storage: "file"` or
      `uploadReference` for a new storage-key or upload-reference column;
    - no rule states when a column is `personal` rather than `sensitive`, or free text.

  - Done when: the spec carries both Decisions and the `null` target, every Known limit has a
    registered gap whose text matches it, the new fixture fails its check, and the three convention
    gaps are registered.
  - Verify: `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`,
    `pnpm exec vitest run tests/docs`, `pnpm typecheck`, `pnpm format:check`, `pnpm lint`
  - Follow-up (task 5 review), one commit with the task 5 `Change:` line: say in How it works that a
    `null` polymorphic target identifies no subject through the link, and that a column carries
    `uploadReference` only when it is an upload's only reference with no foreign key behind it; add
    Decisions D8 (the instance's own business details are party master with no subject, decision 6),
    D9 (`leads.notes` is `sensitive` like `clients.notes`, document notes are `personal`,
    decision 10) and D10 (`organizations.logo` carries `storage: "file"` and no upload reference,
    decision 12 and A13); name draft proposals, not proposals, in D6; say in D7 that an `email_logs`
    row records a send and its outcome. Same Verify as task 5.
  - Follow-up (task 5 re-review), one commit with the task 5 `Change:` line: say in How it works
    that a column carries `uploadReference` when it references an upload no foreign key references,
    since template and contract blocks share upload ids; name in D8 the `business_*` columns and
    `payment_iban`, `payment_bank_name` and `payment_instructions`, not every `payment_*` column;
    drop from D9 the claim that a lead's notes pass to the client on conversion. Same Verify as
    task 5.
  - Follow-up (task 5 third review, owner decision), one commit with the task 5 `Change:` line: drop
    from D9 the claim that a lead's notes are kept before any client exists, since a converted lead
    stays editable; give the re-review its own bullet. Same Verify as task 5.

## Appendix: column assignments

Table and column names are SQL names. Each table names its default class and subject; each bullet
names columns and their whole assignment, in this order: `inherit` (the table's default class and
subject) or the overriding class and subject; the sensitivity; `free text` when `freeText` is `true`
(a bullet without it declares `freeText: false`); then `storage: "file"` and the upload reference
when the column has them. Every column of every table appears in exactly one bullet.

### Task 1

**accounts** (13 columns) — default `credential`, subject principal via `user_id`.

- `id`, `account_id`, `provider_id`, `user_id`, `access_token_expires_at`,
  `refresh_token_expires_at`, `scope`, `created_at`, `updated_at` → inherit, `normal`.
- `access_token`, `refresh_token`, `id_token`, `password` → inherit, `secret`.

**sessions** (9) — default `securityLog`, subject principal via `user_id`.

- `id`, `expires_at`, `active_organization_id`, `user_id`, `created_at`, `updated_at` → inherit,
  `normal`.
- `ip_address`, `user_agent` → inherit, `personal`.
- `token` → `credential`, `secret`.

**two_factors** (7) — default `credential`, subject principal via `user_id`.

- `id`, `user_id`, `verified` → inherit, `normal`.
- `failed_verification_count`, `locked_until` → `securityLog`, `normal` (the two-factor lock state).
- `secret`, `backup_codes` → inherit, `secret`.

**verifications** (6) — default `credential`, subject `indirect`: Better Auth encodes the identifier
per flow (a reset stores its token in `identifier` and the user id in `value`), and rows expire.

- `id`, `expires_at`, `created_at`, `updated_at` → inherit, `normal`.
- `identifier`, `value` → inherit, `secret`.

**users** (9) — default `principal`, subject principal (root, empty path).

- `id`, `email_verified`, `two_factor_enabled`, `must_change_password`, `created_at`, `updated_at` →
  inherit, `normal`.
- `name`, `email` → inherit, `personal`.
- `image` → inherit, `personal`, `storage: "file"`, upload reference `storageKey` (A5: the avatar's
  storage key, matched against `uploads.path`).

**organizations** (6) — default `configuration`, subject none.

- `id`, `slug`, `metadata`, `created_at` → inherit, `normal`.
- `name` → inherit, `personal` (a sole trader's business name, as `settings.business_name`).
- `logo` → inherit, `normal`, `storage: "file"`, no upload reference (decision 12, A13:
  `readUploadReferences` in `apps/web/lib/storage/objectDeletions.ts` counts no upload reference for
  the logo).

**members** (5) — default `principal`, subject principal via `user_id`.

- `id`, `user_id`, `organization_id`, `role`, `created_at` → inherit, `normal`.

**invitations** (8) — default `principal`, subject kinds principal by value `email` (A1: no user row
exists until the invitation is accepted).

- `id`, `organization_id`, `role`, `status`, `expires_at`, `created_at` → inherit, `normal`.
- `email` → inherit, `personal`.
- `inviter_id` → subject principal via `inviter_id`, `normal`.

**api_tokens** (11) — default `configuration`, subject principal via `created_by_user_id`.

- `id`, `name`, `scopes`, `created_by_user_id`, `expires_at`, `revoked_at`, `created_at`,
  `updated_at` → inherit, `normal`.
- `last_used_at` → `securityLog`, `normal` (the token's last use).
- `token_hash` → `credential`, `secret`.
- `token_prefix` → `credential`, `normal` (shown in the UI to tell tokens apart).

**webhook_endpoints** (10) — default `configuration`, subject principal via `created_by_user_id`.

- `id`, `url`, `events`, `active`, `disabled_reason`, `consecutive_failures`, `created_by_user_id`,
  `created_at`, `updated_at` → inherit, `normal`.
- `secret` → `credential`, `secret` (encrypted).

**webhook_deliveries** (11) — default `operationalLog`, subject none.

- `id`, `endpoint_id`, `event`, `status`, `attempt_count`, `attempts`, `last_status_code`,
  `completed_at`, `created_at`, `updated_at` → inherit, `normal` (A12: `recordAttempt` stores the
  attempt number, time, status code and outcome only).
- `payload` → subject `indirect`, `normal` (A11: the allowlist in
  `apps/web/features/webhooks/services/payload.ts` sends record ids and scalar facts only).

**settings** (75) — default `configuration`, subject none.

- `id`, `default_currency`, `default_locale`, `default_timezone`, `payment_terms_days`,
  `proposal_validity_days`, `invoice_prefix`, `proposal_prefix`, `contract_prefix`,
  `credit_note_prefix`, `next_invoice_number`, `next_proposal_number`, `next_contract_number`,
  `next_credit_note_number`, `number_padding_width`, `late_fee_enabled`, `late_fee_type`,
  `late_fee_percentage`, `late_fee_amount_cents`, `late_fee_grace_days`, `late_fee_max_cents`,
  `retention_trash_days`, `retention_financial_days`, `default_hourly_rate_cents`,
  `stripe_publishable_key`, `email_provider`, `smtp_host`, `smtp_port`, `smtp_secure`,
  `reminder_before_due_days`, `reminder_after_due_days`, `backup_destination`, `backup_cadence`,
  `backup_retention_daily`, `backup_retention_weekly`, `backup_retention_monthly`,
  `backup_s3_bucket`, `backup_s3_region`, `backup_s3_endpoint`, `mcp_enabled`, `created_at`,
  `updated_at` → inherit, `normal`.
- `default_notes_invoice`, `default_invoice_footer`, `default_notes_proposal` → inherit, `normal`,
  free text.
- `smtp_user`, `email_from_name`, `email_from_address` → inherit, `personal`.
- `stripe_test_connection_at`, `email_test_send_at`, `backup_test_connection_at`,
  `backup_last_success_at`, `backup_last_failure_at` → `operationalLog`, `normal`.
- `backup_last_failure_reason` → `operationalLog`, `normal`, free text.
- `business_name`, `business_email`, `business_phone`, `business_website`, `business_tax_id`,
  `business_address_line1`, `business_address_line2`, `business_city`, `business_state`,
  `business_postal_code` → `partyMaster`, subject none (decision 6), `personal`.
- `business_logo_upload_id`, `business_country` → `partyMaster`, subject none, `normal`.
- `payment_iban`, `payment_bank_name` → `partyMaster`, subject none, `sensitive` (`payment_iban` is
  encrypted).
- `payment_instructions` → `partyMaster`, subject none, `sensitive`, free text.
- `stripe_secret_key`, `stripe_webhook_secret`, `smtp_pass`, `resend_api_key`,
  `backup_s3_access_key`, `backup_s3_secret_key` → `credential`, `secret` (all six encrypted).

**tax_rates** (7) — default `configuration`, subject none.

- `id`, `name`, `percentage`, `is_default`, `created_at`, `updated_at`, `deleted_at` → inherit,
  `normal`.

**templates** (12) — default `configuration`, subject none.

- `id`, `type`, `name`, `page_settings`, `is_default`, `is_system`, `created_at`, `updated_at`,
  `deleted_at` → inherit, `normal`.
- `description`, `subject` → inherit, `normal`, free text.
- `blocks` → subject `indirect`, `normal`, free text, upload reference `blockUploadIds` (A5).

### Task 2

**clients** (21) — default `partyMaster`, subject party (root, empty path).

- `id`, `country`, `currency`, `locale`, `default_hourly_rate_cents`, `image_upload_id` (the avatar
  upload resolves to party master through it), `created_at`, `updated_at`, `deleted_at` → inherit,
  `normal`.
- `name`, `website`, `tax_id`, `address_line1`, `address_line2`, `city`, `state`, `postal_code` →
  inherit, `personal`.
- `email`, `phone` → `contactPoint`, `personal`.
- `notes` → inherit, `sensitive`, free text (encrypted).
- `portal_token` → `credential`, `secret`.

**client_contacts** (10) — default `partyMaster`, subject party (root, empty path; `client_id` links
the contact to the client's party).

- `id`, `client_id`, `is_primary`, `created_at`, `updated_at`, `deleted_at` → inherit, `normal`.
- `role` → inherit, `normal`, free text (A17).
- `name` → inherit, `personal`.
- `email`, `phone` → `contactPoint`, `personal`.

**leads** (15) — default `prospect`, subject party (root, empty path).

- `id`, `status`, `converted_at`, `converted_to_client_id`, `created_at`, `updated_at`, `deleted_at`
  → inherit, `normal`.
- `first_name`, `last_name`, `company` (A7) → inherit, `personal`.
- `email`, `phone` → `contactPoint`, `personal`.
- `notes` → inherit, `sensitive`, free text (decision 10).
- `source` (A17), `lost_reason` → inherit, `personal`, free text.

**proposals** (29) — default `quote`, subject party via `client_id`; states on `status`: `draft` →
`quote`, `sent` → `correspondence`, `rejected` → `correspondence`, `accepted` → `contractEvidence`.

- `id`, `project_id`, `client_id`, `template_id`, `pdf_upload_id`, `number`, `status`, `currency`,
  `discount_type`, `discount_percentage`, `discount_amount_cents`, `subtotal_cents`,
  `discount_amount_total_cents`, `tax_amount_cents`, `total_cents`, `valid_until`, `issued_at`,
  `locked_at`, `responded_at`, `created_at`, `updated_at`, `deleted_at` → inherit, `normal`.
- `responded_ip` → inherit, `personal`.
- `notes`, `rejection_reason` → inherit, `personal`, free text (decision 10).
- `first_viewed_at`, `last_viewed_at`, `view_count` → `operationalLog` (decision 1), `personal`.
- `public_token` → `credential`, `secret`.

**proposal_otps** (10) — default `credential`, subject party via `proposal_id` → `client_id`.

- `id`, `proposal_id`, `action`, `expires_at`, `created_at` → inherit, `normal`.
- `attempts`, `used_at`, `invalidated_at` → `securityLog`, `normal`.
- `code_hash` → inherit, `secret`.
- `email` → subject kinds party by value `email` (A1), `personal`.

**contracts** (19) — default `contractEvidence`, subject party via `client_id`; states on `status`:
`draft` → `workRecord` (decision 9), `sent`, `signed`, `expired`, `terminated` → `contractEvidence`.

- `id`, `project_id`, `client_id`, `proposal_id`, `template_id`, `pdf_upload_id`, `number`,
  `status`, `issued_at`, `effective_from`, `effective_until`, `terminated_at`, `created_at`,
  `updated_at`, `deleted_at` → inherit, `normal`.
- `title` → inherit, `normal`, free text.
- `termination_reason` → inherit, `personal`, free text.
- `blocks` → subject `indirect`, `personal`, free text, upload reference `blockUploadIds` (A5).
- `public_token` → `credential`, `secret`.

**contract_signatures** (10) — default `contractEvidence`, subject party via `contract_id` →
`client_id`.

- `id`, `contract_id`, `signed_pdf_upload_id`, `signed_at`, `created_at` → inherit, `normal`.
- `consent_text` → inherit, `personal` (A16: the consent sentence quotes `settings.business_name`).
- `ip_address`, `user_agent` → inherit, `personal`.
- `signer_name`, `signer_email` → subject kinds party by value `signer_name`, `signer_email` (A1),
  `personal`.

**invoices** (32) — default `fiscalDocument`, subject party via `client_id`; states on `status`:
`draft` → `workRecord` (decision 9), `sent`, `paid` → `fiscalDocument`.

- `id`, `project_id`, `client_id`, `proposal_id`, `recurring_invoice_id`, `template_id`,
  `pdf_upload_id`, `number`, `status`, `currency`, `exchange_rate`, `discount_type`,
  `discount_percentage`, `discount_amount_cents`, `subtotal_cents`, `discount_amount_total_cents`,
  `tax_amount_cents`, `total_cents`, `amount_paid_cents`, `issue_date`, `due_date`, `paid_at`,
  `late_fee_cents`, `last_reminder_sent_at` (A2), `created_at`, `updated_at`, `deleted_at` →
  inherit, `normal`.
- `notes` → inherit, `personal`, free text (decision 10).
- `first_viewed_at`, `last_viewed_at`, `view_count` → `operationalLog` (decision 1), `personal`.
- `public_token` → `credential`, `secret`.

**credit_notes** (13) — default `fiscalDocument`, subject party via `invoice_id` → `client_id`.

- `id`, `invoice_id`, `pdf_upload_id`, `number`, `currency`, `subtotal_cents`, `tax_amount_cents`,
  `total_cents`, `issued_at`, `created_at`, `updated_at`, `deleted_at` → inherit, `normal`.
- `reason` → inherit, `personal`, free text.

**line_items** (22) — class and subject from parent via `proposal_id`, `invoice_id`,
`credit_note_id` (A4).

- `id`, `proposal_id`, `invoice_id`, `credit_note_id`, `tax_rate_id`, `position`, `unit`,
  `quantity`, `unit_price_cents`, `discount_type`, `discount_percentage`, `discount_amount_cents`,
  `tax_percentage_snapshot`, `subtotal_cents`, `tax_amount_cents`, `total_cents`,
  `source_time_entry_id`, `source_expense_id`, `created_at`, `updated_at`, `deleted_at` → inherit,
  `normal`.
- `description` → inherit, `normal`, free text.

**payments** (12) — default `supportingVoucher` (decision 6), subject party via `invoice_id` →
`client_id`.

- `id`, `invoice_id`, `method`, `amount_cents`, `currency`, `paid_at`, `stripe_payment_intent_id`,
  `created_at`, `updated_at`, `deleted_at` → inherit, `normal`.
- `reference`, `notes` → inherit, `personal`, free text (decision 10; a bank reference often carries
  the payer's name).

**expenses** (15) — default `supportingVoucher`, subject party via `client_id` (a row without a
client has no subject).

- `id`, `project_id`, `client_id`, `amount_cents`, `currency`, `category`, `spent_at`,
  `receipt_upload_id` (the receipt upload resolves to supporting voucher through it), `rebillable`,
  `markup_percentage`, `invoiced_in_id`, `created_at`, `updated_at`, `deleted_at` → inherit,
  `normal`.
- `description` → inherit, `normal`, free text.

**recurring_invoices** (22) — default `workRecord`, subject party via `client_id`.

- `id`, `client_id`, `project_id`, `template_id`, `name`, `status`, `cadence`, `cadence_day`,
  `next_run_at`, `last_run_at`, `end_after_count`, `end_by_date`, `occurrences_generated`,
  `auto_send`, `currency`, `included_hours`, `overage_rate_cents`, `created_at`, `updated_at`,
  `deleted_at` → inherit, `normal`.
- `line_items_blueprint` → inherit, `normal`, free text.
- `notes` → inherit, `personal`, free text.

**email_logs** (14) — default `correspondence` (decision 6), subject polymorphic `document_type` /
`document_id` → `proposal`: `proposals`, `invoice`: `invoices`, `contract`: `contracts` (team
invitation emails leave both null).

- `id`, `document_type`, `document_id`, `template_id`, `status`, `pdf_attached`, `provider`,
  `provider_message_id`, `sent_at`, `created_at` → inherit, `normal`.
- `recipient_email`, `recipient_name` → subject kinds party and principal by value
  `recipient_email`, `recipient_name` (A1, decision 11), `personal`.
- `subject` → inherit, `personal`, free text.
- `error_message` → inherit, `personal`, free text (A7: the provider's error message, which can
  quote the recipient address).

### Task 3

**projects** (13) — default `workRecord`, subject party via `client_id`.

- `id`, `client_id`, `name`, `status`, `currency`, `budget_cents`, `hourly_rate_cents`,
  `start_date`, `end_date`, `created_at`, `updated_at`, `deleted_at` → inherit, `normal`.
- `description` → inherit, `normal`, free text.

**tasks** (13) — default `workRecord`, subject party via `project_id` → `client_id`.

- `id`, `project_id`, `status`, `priority`, `due_at`, `completed_at`, `position`,
  `hourly_rate_cents`, `created_at`, `updated_at`, `deleted_at` → inherit, `normal`.
- `title`, `description` → inherit, `normal`, free text.

**time_entries** (16) — default `workRecord` (decision 6), subject party via `project_id` →
`client_id`.

- `id`, `project_id`, `task_id`, `started_at`, `ended_at`, `duration_seconds`, `billable`,
  `hourly_rate_override_cents`, `hourly_rate_snapshot_cents`, `source`, `invoiced_in_id`,
  `created_at`, `updated_at`, `deleted_at` → inherit, `normal`.
- `user_id` → subject principal via `user_id`, `normal`.
- `description` → inherit, `normal`, free text.

**attachments** (10) — class and subject from parent via `client_id`, `project_id`, `invoice_id`,
`expense_id` (A4).

- `id`, `client_id`, `project_id`, `invoice_id`, `expense_id`, `upload_id`, `created_at`,
  `updated_at` → inherit, `normal`.
- `uploaded_by_user_id` → subject principal via `uploaded_by_user_id`, `normal`.
- `title` → inherit, `normal`, free text.

**uploads** (8) — class and subject from the referencing column (A4): a foreign key into
`uploads.id` or an upload reference (A5).

- `id`, `bucket`, `mime_type`, `size_bytes`, `checksum_sha256`, `created_at` → inherit, `normal`.
- `filename` → inherit, `personal` (file names often carry a person's name).
- `path` → inherit, `normal`, `storage: "file"`.

**activity_logs** (8) — default `operationalLog`, subject polymorphic `entity_type` / `entity_id` →
`client`: `clients`, `lead`: `leads`, `project`: `projects`, `proposal`: `proposals`, `invoice`:
`invoices`, `contract`: `contracts`, `credit_note`: `credit_notes`, `recurring_invoice`:
`recurring_invoices`, `time_entry`: `time_entries`, `expense`: `expenses`, `payment`: `payments`
(every value of the `entity_type` enum).

- `id`, `entity_type`, `entity_id`, `action`, `message_key`, `read_at`, `created_at` → inherit,
  `normal`.
- `message_args` → subject `indirect`, `personal`, free text (A19).

**audit_logs** (10) — default `audit`, subject principal via `actor_user_id`.

- `id`, `event`, `actor_user_id`, `actor_role`, `created_at` → inherit, `normal`.
- `target_entity_type`, `target_entity_id` → subject polymorphic over the 27 target values found in
  every writer (A6): `user`: `users`, `team_member`: `users` (the id is the user's), `client`:
  `clients`, `client_contact`: `client_contacts`, `lead`: `leads`, `project`: `projects`, `task`:
  `tasks`, `time_entry`: `time_entries`, `proposal`: `proposals`, `contract`: `contracts`,
  `invoice`: `invoices`, `credit_note`: `credit_notes`, `payment`: `payments`, `expense`:
  `expenses`, `recurring_invoice`: `recurring_invoices`, `attachment`: `attachments`,
  `activity_log`: `activity_logs`, `data_export`: `data_exports`, `report_export`: `report_exports`,
  `template`: `templates`, `tax_rate`: `tax_rates`, `settings`: `settings`, `api_token`:
  `api_tokens`, `webhook_endpoint`: `webhook_endpoints`, and `instance`, `report`, `team_invitation`
  → `null` (no table); `normal`.
- `ip_address`, `user_agent` → inherit, `personal`.
- `metadata` → subject `indirect`, `personal`, free text (A7, A18; C12-3 wants ids only, see the gap
  of task 4).

**data_exports** (15) — default `operationalLog`, subject principal via `requested_by_user_id`.

- `id`, `scope`, `status`, `progress`, `started_at`, `completed_at`, `requested_by_user_id`,
  `size_bytes`, `entry_count`, `created_at`, `updated_at` → inherit, `normal`.
- `client_id` → subject party via `client_id`, `normal`.
- `failure_reason` → inherit, `normal`, free text.
- `filename` → inherit, `personal` (A7: a client export's filename carries the client's name).
- `storage_key` → inherit, `personal` (A7: it ends in the filename), `storage: "file"` (the archive
  holds the subject's data).

**report_exports** (11) — default `operationalLog`, subject principal via `requested_by_user_id`.

- `id`, `report`, `status`, `requested_by_user_id`, `started_at`, `completed_at`, `created_at`,
  `updated_at` → inherit, `normal`.
- `filters` → subject `indirect`, `normal`.
- `failure_reason` → inherit, `normal`, free text.
- `storage_key` → inherit, `normal`, `storage: "file"`.

**object_deletions** (6) — default `operationalLog`, subject none.

- `id`, `bucket`, `attempts`, `last_attempt_at`, `created_at` → inherit, `normal`.
- `key` → inherit, `personal` (A7: the key of a deleted export or upload can carry a name),
  `storage: "file"`.
