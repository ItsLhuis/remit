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
- **Vocabulary** (`types.ts`). Twenty lifecycle classes: the R12-1 list without `file` (decision 3)
  plus the five of decision 1 — `fiscalDocument`, `ledger`, `supportingVoucher`, `correspondence`,
  `contractEvidence`, `partyMaster`, `contactPoint`, `prospect`, `candidate`, `hr`,
  `consentEvidence`, `suppression`, `operationalLog`, `securityLog`, `audit`, `credential`,
  `configuration`, `principal`, `workRecord`, `quote`. Sensitivity
  `normal | personal | sensitive | secret`. A table declares `class` (a class,
  `{ fromParent: [foreign-key properties] }` or `{ fromReferencingColumn: true }`), `subject`, an
  optional `states` rule (`{ column, classes: { <enum value>: <class> } }`) and `columns`. Every
  column declares `sensitivity` and `freeText` explicitly (decision 4); `class` and `subject` appear
  only as overrides (decision 2). A column that holds an object-storage key carries
  `storage: "file"` (decision 3).
- **Subject links** (decision 5, A1):
  `{ kind: "party" | "principal", path: [foreign-key properties] }` (an empty path means the row is
  itself a subject root), `{ kind, byValue: [columns] }`,
  `{ polymorphic: { typeColumn, idColumn, targets: { <type value>: <table> } } }` (the kind is that
  of the target table's subject), `{ kind: "none" }` and `{ kind: "indirect" }`. Subject roots
  today: `party` → `clients`, `client_contacts`, `leads`; `principal` → `users`.
- **Which test project.** Importing `@/database/schema` loads `apps/web/lib/config/env.ts`, which
  exits the process when the environment is unset; `apps/web/database/schema/helpers.ts` reads
  `env.REMIT_ENCRYPTION_KEY` at load and nothing else in the schema reads the env. The export
  manifest test answers this by running in the integration project, but that project's setup
  truncates every table before each test, so it needs the test Postgres running, and `pnpm test`,
  `pnpm check` and `vitest related` never run it. The registry test is the one contributors must hit
  at the schema change, so it runs in the web `node` unit project instead:
  `apps/web/database/__tests__/dataClasses.test.ts`, with `"database/**/__tests__/**"` added to
  `nodeTests` in `apps/web/vitest.config.ts` (the existing `*.integration.test.ts` files there stay
  in the integration project through both projects' excludes), and
  `vi.mock("@/lib/config/env", () => ({ env: { REMIT_ENCRYPTION_KEY: <32 zero bytes, base64> } }))`
  with a comment saying why. If the schema later reads another env value at load, the test fails on
  import, loudly.
- **Unchanged.** No file under `apps/web/features/dataExport/services/`,
  `apps/web/scripts/core/domainData/`, `apps/web/database/schema/` or `apps/web/drizzle/` changes in
  any task.
- **Changelog.** The registry reaches no instance, so no `CHANGELOG.md` entry. A pull request that
  carries it needs the `no-changelog` label, because `apps/web/database/` is a shipped root of the
  changelog gate.
- **Assignments.** The appendix lists, per table, the assignment of every column; columns the
  proposal does not name are listed separately for owner review. An implementer follows the appendix
  and stops to ask when the schema disagrees with it.

## Tasks

- [ ] 1. Registry vocabulary, checks, and the instance and access tables
  - Do: create `apps/web/database/dataClasses/types.ts` and `index.ts` as above; classify
    `accounts`, `sessions`, `two_factors`, `verifications`, `users` (`auth.ts`), `organizations`,
    `members`, `invitations`, `api_tokens`, `webhook_endpoints`, `webhook_deliveries`, `settings`,
    `tax_rates` and `templates` per the appendix; move the `nodeTests` entry and write
    `apps/web/database/__tests__/dataClasses.test.ts`, which for every declared table checks: the
    table exists in `@/database/schema` and its column keys equal the schema's; every `fromParent`
    property is a foreign key of the table (read with `getTableConfig`) whose target is declared;
    every subject path walks declared Drizzle foreign keys hop by hop and ends at a root of its
    kind, and an empty path appears only on a root; every `byValue`, `typeColumn`, `idColumn` and
    `states.column` exists; a `typeColumn` or `states.column` that is a Postgres enum maps every
    enum value; every polymorphic target is a schema table; every column of sensitivity `secret`
    resolves to class `credential` (A3); and, for both export scopes, no column that
    `getExportTables(scope)` includes (imported from `@/features/dataExport/services`) resolves to
    class `credential` or sensitivity `secret`. Each check has a failing case proven by a fixture
    registry in the same test file, not only by today's data.
  - Done when: the fourteen tables are declared, the test passes in the `node` project, and a
    fixture with a `secret` non-credential column, a dangling path hop and an unmapped enum value
    each makes its check fail.
  - Verify: `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`,
    `pnpm typecheck`, `pnpm lint`

- [ ] 2. Parties, prospects and documents
  - Do: classify `clients`, `client_contacts`, `leads`, `proposals`, `proposal_otps`, `contracts`,
    `contract_signatures`, `invoices`, `credit_notes`, `line_items`, `payments`, `expenses`,
    `recurring_invoices` and `email_logs` per the appendix, including the `states` rules on
    `proposals`, `contracts` and `invoices`, the `fromParent` class of `line_items`, the A1
    `byValue` subjects and the `email_logs` polymorphic subject. Waits for the owner's answers to
    proposal questions 9 and 10; the appendix shows the recommended answers.
  - Done when: the twenty-eight tables declared so far pass every check of task 1.
  - Verify: `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`,
    `pnpm typecheck`, `pnpm lint`

- [ ] 3. Work, logs and files, and the completeness check
  - Do: classify `projects`, `tasks`, `time_entries`, `attachments`, `uploads`, `activity_logs`,
    `audit_logs`, `data_exports`, `report_exports` and `object_deletions` per the appendix (the
    `audit_logs` polymorphic targets are the `targetEntityType` values that `writeAudit` call sites
    pass, found by searching for them). Add the completeness checks: every table exported by
    `@/database/schema` is declared, no declared table is missing from the schema, and every foreign
    key into `uploads.id` comes from a declared column of a table whose class is not
    `{ fromReferencingColumn: true }`.
  - Done when: all 38 tables and 543 columns are declared, and the test fails when a table is
    removed from the registry or a fixture schema table is added without one.
  - Verify: `pnpm exec vitest run apps/web/database/__tests__/dataClasses.test.ts`,
    `pnpm typecheck`, `pnpm lint`, `pnpm test`

- [ ] 4. Spec and guidance
  - Do: write `openspec/specs/data-classification/spec.md` with the `write-spec` skill: the
    requirements "Every column declares a data class, a sensitivity, a free-text flag and a subject
    link", "A secret column is a credential" and "A credential or secret column never travels in an
    export", each anchored on the test; Known limits: custom fields are not covered (decision 7);
    per-row resolution of `fromParent`, `fromReferencingColumn`, `states` and polymorphic subjects
    belongs to consumers, none of which exist yet; the Portuguese customer-facing quote is a fiscal
    document only once `legal-entities` gives the registry an entity regime; subject roots are
    today's tables until `parties`; `verifications` is `indirect`. Add to
    `.agents/rules/database.md` that a schema change declares every new table and column in
    `apps/web/database/dataClasses/`, and to `docs/architecture/ARCHITECTURE.md`, beside the export
    manifest and domain inventory duties, the registry and its test.
  - Done when: the spec states what the registry and its test enforce, and both guidance files name
    the duty.
  - Verify: `pnpm exec vitest run --project repository`, `pnpm format:check`, `pnpm lint`

## Appendix: column assignments for owner review

Column names are SQL names. "Inherit" means the table's default class and subject. Sensitivity is
`normal` and free text is off unless stated. Under each table, **Not named in the proposal** lists
every column the proposal does not name explicitly, for owner review; **Named** gives the remaining
attributes of the columns whose class the proposal and decisions already fix.

### Task 1

**accounts** — default `credential`, subject principal via `user_id`.

- Not named in the proposal: `id`, `user_id`, `created_at`, `updated_at` → inherit.
- Named: `access_token`, `refresh_token`, `id_token`, `password` → `secret`; `account_id`,
  `provider_id`, `access_token_expires_at`, `refresh_token_expires_at`, `scope` → `normal`.

**sessions** — default `securityLog`, subject principal via `user_id`.

- Not named in the proposal: `id`, `expires_at`, `active_organization_id`, `user_id`, `created_at`,
  `updated_at` → inherit.
- Named: `token` → `credential`, `secret`; `ip_address`, `user_agent` → inherit, `personal`.

**two_factors** — default `credential`, subject principal via `user_id`.

- Not named in the proposal: `id`, `user_id`, `verified` → inherit; `failed_verification_count`,
  `locked_until` → `securityLog` (the proposal's "two-factor lock state").
- Named: `secret`, `backup_codes` → `secret`.

**verifications** — default `credential`, subject `indirect`: Better Auth encodes the identifier per
flow (a reset stores its token in `identifier` and the user id in `value`), and rows expire.

- Not named in the proposal: `id`, `created_at`, `updated_at` → inherit.
- Named: `identifier`, `value` → `secret`; `expires_at` → `normal`.

**users** — default `principal`, subject principal (root, empty path).

- Not named in the proposal: `id`, `created_at`, `updated_at` → inherit.
- Named: `name`, `email`, `image` → `personal`; `email_verified`, `two_factor_enabled`,
  `must_change_password` → `normal`.

**organizations** — default `configuration`, subject none.

- Not named in the proposal: `id`, `created_at` → inherit.
- Named: `name` → `personal` (a sole trader's business name, as `settings.business_name`); `slug`,
  `logo`, `metadata` → `normal`.

**members** — default `principal`, subject principal via `user_id`.

- Not named in the proposal: `id`, `created_at` → inherit.
- Named: `user_id`, `organization_id`, `role` → `normal`.

**invitations** — default `principal`, subject principal by value `email` (A1: no user row exists
until the invitation is accepted).

- Not named in the proposal: `id`, `created_at` → inherit.
- Named: `email` → `personal`; `inviter_id` → subject principal via `inviter_id`; `organization_id`,
  `role`, `status`, `expires_at` → `normal`.

**api_tokens** — default `configuration`, subject principal via `created_by_user_id`.

- Not named in the proposal: `id`, `created_at`, `updated_at` → inherit; `last_used_at` →
  `securityLog` (the proposal's "token last use").
- Named: `token_hash` → `credential`, `secret`; `token_prefix` → `credential`, `normal` (shown in
  the UI to tell tokens apart); `name`, `scopes`, `created_by_user_id`, `expires_at`, `revoked_at` →
  `normal`.

**webhook_endpoints** — default `configuration`, subject principal via `created_by_user_id`.

- Not named in the proposal: none.
- Named: `secret` → `credential`, `secret`; `id`, `url`, `events`, `active`, `disabled_reason`,
  `consecutive_failures`, `created_by_user_id`, `created_at`, `updated_at` → `normal`.

**webhook_deliveries** — default `operationalLog`, subject none.

- Not named in the proposal: `id`, `endpoint_id`, `event`, `status`, `attempt_count`,
  `last_status_code`, `completed_at`, `created_at`, `updated_at` → inherit.
- Named: `payload`, `attempts` → subject `indirect`, `personal` (event payloads carry client names
  and emails; attempts carry response bodies).

**settings** — default `configuration`, subject none.

- Not named in the proposal: `id`, `created_at`, `updated_at` → inherit;
  `stripe_test_connection_at`, `email_test_send_at`, `backup_test_connection_at`,
  `backup_last_success_at`, `backup_last_failure_at` → `operationalLog`;
  `backup_last_failure_reason` → `operationalLog`, free text.
- Named: the twelve `business_*` columns → `partyMaster`, subject none (decision 6), `personal`,
  except `business_logo_upload_id` and `business_country` → `normal`; `payment_iban`,
  `payment_bank_name` → `partyMaster`, `sensitive`; `payment_instructions` → `partyMaster`,
  `sensitive`, free text; `stripe_secret_key`, `stripe_webhook_secret`, `smtp_pass`,
  `resend_api_key`, `backup_s3_access_key`, `backup_s3_secret_key` → `credential`, `secret`;
  `smtp_user`, `email_from_name`, `email_from_address` → `personal`; `default_notes_invoice`,
  `default_invoice_footer`, `default_notes_proposal` → free text; every other named column →
  `normal`.

**tax_rates** — default `configuration`, subject none.

- Not named in the proposal: none ("all of `tax_rates`").
- Named: every column → `normal`.

**templates** — default `configuration`, subject none.

- Not named in the proposal: none ("all of `templates`").
- Named: `description`, `subject` → free text; `blocks` → subject `indirect`, free text; every other
  column → `normal`.

### Task 2

**clients** — default `partyMaster`, subject party (root, empty path).

- Not named in the proposal: `email`, `phone` → `contactPoint`, `personal`; `website`, `tax_id`,
  `address_line1`, `address_line2`, `city`, `state`, `postal_code` → inherit, `personal`; `id`,
  `country`, `currency`, `locale`, `default_hourly_rate_cents`, `image_upload_id` (the avatar upload
  resolves to party master through it), `deleted_at`, `created_at`, `updated_at` → inherit.
- Named: `name` → `personal`; `notes` → `sensitive`, free text; `portal_token` → `credential`,
  `secret`.

**client_contacts** — default `partyMaster`, subject party (root, empty path; `client_id` links the
contact to the client's party).

- Not named in the proposal (every column): `name` → `personal`; `email`, `phone` → `contactPoint`,
  `personal`; `id`, `client_id`, `role`, `is_primary`, `deleted_at`, `created_at`, `updated_at` →
  inherit.

**leads** — default `prospect`, subject party (root, empty path).

- Not named in the proposal (every column): `first_name`, `last_name` → `personal`; `email`, `phone`
  → `contactPoint`, `personal`; `notes` → `sensitive`, free text (question 10); `lost_reason` →
  `personal`, free text; `id`, `company`, `source`, `status`, `converted_at`,
  `converted_to_client_id`, `deleted_at`, `created_at`, `updated_at` → inherit.

**proposals** — default `quote`, subject party via `client_id`; states on `status`: `draft` →
`quote`, `sent` → `correspondence`, `rejected` → `correspondence`, `accepted` → `contractEvidence`.

- Not named in the proposal: `id`, `project_id`, `client_id`, `template_id`, `pdf_upload_id`,
  `deleted_at`, `created_at`, `updated_at` → inherit.
- Named: `notes`, `rejection_reason` → `personal`, free text (question 10); `responded_ip` →
  `personal`; `public_token` → `credential`, `secret`; `first_viewed_at`, `last_viewed_at`,
  `view_count` → `operationalLog` (decision 1), `personal`; every other named column → `normal`.

**proposal_otps** — default `credential`, subject party via `proposal_id` → `client_id`.

- Not named in the proposal: `id`, `proposal_id`, `action`, `expires_at`, `created_at` → inherit;
  `attempts`, `used_at`, `invalidated_at` → `securityLog`.
- Named: `code_hash` → `secret`; `email` → subject party by value `email` (A1), `personal`.

**contracts** — default `contractEvidence`, subject party via `client_id`; states on `status`:
`draft` → `workRecord` (question 9), `sent`, `signed`, `expired`, `terminated` → `contractEvidence`.

- Not named in the proposal: `title` → free text; `termination_reason` → `personal`, free text;
  `id`, `project_id`, `client_id`, `proposal_id`, `template_id`, `pdf_upload_id`, `number`,
  `status`, `issued_at`, `effective_from`, `effective_until`, `terminated_at`, `deleted_at`,
  `created_at`, `updated_at` → inherit.
- Named: `public_token` → `credential`, `secret`; `blocks` → subject `indirect`, `personal`, free
  text.

**contract_signatures** — default `contractEvidence`, subject party via `contract_id` → `client_id`.

- Not named in the proposal: `ip_address`, `user_agent` → `personal`; `id`, `contract_id`,
  `consent_text` (the text the signer agreed to, part of the signature evidence),
  `signed_pdf_upload_id`, `signed_at`, `created_at` → inherit.
- Named: `signer_name`, `signer_email` → subject party by value `signer_name`, `signer_email` (A1),
  `personal`.

**invoices** — default `fiscalDocument`, subject party via `client_id`; states on `status`: `draft`
→ `workRecord` (question 9), `sent`, `paid` → `fiscalDocument`.

- Not named in the proposal: `notes` → `personal`, free text (question 10); `id`, `project_id`,
  `client_id`, `proposal_id`, `recurring_invoice_id`, `template_id`, `pdf_upload_id`, `number`,
  `status`, `currency`, `exchange_rate`, `discount_type`, `discount_percentage`,
  `discount_amount_cents`, `subtotal_cents`, `discount_amount_total_cents`, `tax_amount_cents`,
  `total_cents`, `amount_paid_cents`, `issue_date`, `due_date`, `paid_at`, `late_fee_cents`,
  `deleted_at`, `created_at`, `updated_at` → inherit.
- Named: `public_token` → `credential`, `secret`; `first_viewed_at`, `last_viewed_at`, `view_count`
  → `operationalLog`, `personal`; `last_reminder_sent_at` → inherit (A2).

**credit_notes** — default `fiscalDocument`, subject party via `invoice_id` → `client_id`.

- Not named in the proposal (every column): `reason` → `personal`, free text; `id`, `invoice_id`,
  `pdf_upload_id`, `number`, `currency`, `subtotal_cents`, `tax_amount_cents`, `total_cents`,
  `issued_at`, `deleted_at`, `created_at`, `updated_at` → inherit.

**line_items** — class and subject from parent via `proposal_id`, `invoice_id`, `credit_note_id`.

- Not named in the proposal: none ("all 22 columns").
- Named: `description` → free text; every other column → `normal`.

**payments** — default `supportingVoucher` (decision 6), subject party via `invoice_id` →
`client_id`.

- Not named in the proposal (every column): `reference`, `notes` → `personal`, free text (a bank
  reference often carries the payer's name); `id`, `invoice_id`, `method`, `amount_cents`,
  `currency`, `paid_at`, `stripe_payment_intent_id`, `deleted_at`, `created_at`, `updated_at` →
  inherit.

**expenses** — default `supportingVoucher`, subject party via `client_id` (a row without a client
has no subject).

- Not named in the proposal (every column): `description` → free text; `id`, `project_id`,
  `client_id`, `amount_cents`, `currency`, `category`, `spent_at`, `receipt_upload_id` (the receipt
  upload resolves to supporting voucher through it), `rebillable`, `markup_percentage`,
  `invoiced_in_id`, `deleted_at`, `created_at`, `updated_at` → inherit.

**recurring_invoices** — default `workRecord`, subject party via `client_id`.

- Not named in the proposal: `id`, `client_id`, `project_id`, `template_id`, `deleted_at`,
  `created_at`, `updated_at` → inherit.
- Named: `notes` → `personal`, free text; `line_items_blueprint` → free text; every other named
  column → `normal`.

**email_logs** — default `correspondence` (decision 6), subject polymorphic `document_type` /
`document_id` → `proposal`: `proposals`, `invoice`: `invoices`, `contract`: `contracts`.

- Not named in the proposal: `id`, `document_type`, `document_id`, `template_id`, `pdf_attached`,
  `provider`, `sent_at`, `created_at` → inherit.
- Named: `recipient_email`, `recipient_name` → subject party by value `recipient_email`,
  `recipient_name` (A1), `personal`; `subject` → `personal`, free text; `error_message` → free text;
  `status`, `provider_message_id` → `normal`.

### Task 3

**projects** — default `workRecord`, subject party via `client_id`.

- Not named in the proposal: `id`, `client_id`, `deleted_at`, `created_at`, `updated_at` → inherit.
- Named: `description` → free text; every other named column → `normal`.

**tasks** — default `workRecord`, subject party via `project_id` → `client_id`.

- Not named in the proposal: `id`, `project_id`, `deleted_at`, `created_at`, `updated_at` → inherit.
- Named: `title`, `description` → free text; every other named column → `normal`.

**time_entries** — default `workRecord` (decision 6), subject party via `project_id` → `client_id`.

- Not named in the proposal: `id`, `project_id`, `task_id`, `deleted_at`, `created_at`, `updated_at`
  → inherit.
- Named: `user_id` → subject principal via `user_id`; `description` → free text; every other named
  column → `normal`.

**attachments** — class and subject from parent via `client_id`, `project_id`, `invoice_id`,
`expense_id`.

- Not named in the proposal: none ("the 10 columns of `attachments`").
- Named: `title` → free text; `uploaded_by_user_id` → subject principal via `uploaded_by_user_id`;
  every other column → `normal`.

**uploads** — class and subject from the referencing column.

- Not named in the proposal: none ("the 8 columns of `uploads`").
- Named: `filename` → `personal` (file names often carry a person's name); `path` →
  `storage: "file"`; every other column → `normal`.

**activity_logs** — default `operationalLog`, subject polymorphic `entity_type` / `entity_id` → the
eleven `entity_type` values mapped to `clients`, `leads`, `projects`, `proposals`, `invoices`,
`contracts`, `credit_notes`, `recurring_invoices`, `time_entries`, `expenses`, `payments`.

- Not named in the proposal: `id`, `entity_type`, `entity_id`, `action`, `message_key`, `read_at`,
  `created_at` → inherit.
- Named: `message_args` → subject `indirect`, `personal`.

**audit_logs** — default `audit`, subject principal via `actor_user_id`.

- Not named in the proposal: `target_entity_type`, `target_entity_id` → subject polymorphic over the
  target types `writeAudit` call sites pass; `ip_address`, `user_agent` → `personal`; `id`, `event`,
  `actor_user_id`, `actor_role`, `created_at` → inherit.
- Named: `metadata` → subject `indirect` (C12-3: ids only).

**data_exports** — default `operationalLog`, subject principal via `requested_by_user_id`.

- Not named in the proposal (every column): `client_id` → subject party via `client_id`;
  `storage_key` → `storage: "file"` (the archive holds the subject's data); `failure_reason` → free
  text; `id`, `scope`, `status`, `progress`, `started_at`, `completed_at`, `requested_by_user_id`,
  `filename`, `size_bytes`, `entry_count`, `created_at`, `updated_at` → inherit.

**report_exports** — default `operationalLog`, subject principal via `requested_by_user_id`.

- Not named in the proposal: `storage_key` → `storage: "file"`; `failure_reason` → free text; `id`,
  `report`, `status`, `requested_by_user_id`, `started_at`, `completed_at`, `created_at`,
  `updated_at` → inherit.
- Named: `filters` → subject `indirect`.

**object_deletions** — default `operationalLog`, subject none.

- Not named in the proposal (every column): `key` → `storage: "file"`; `id`, `bucket`, `attempts`,
  `last_attempt_at`, `created_at` → inherit.
