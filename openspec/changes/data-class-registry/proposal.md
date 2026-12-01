# data-class-registry

## Product position

R12-1 (accepted as a recommendation with the R12 answers, owner decisions phase 2) makes a
data-class registry a Layer 0 one-way door: every column declares a data class from a closed list
and a subject link, and erasure, export, retention, AI exclusion and the BI schema read it. GAP-11
records the gap: no column declares a class, so none of those can be derived from the schema.

Who gains: the owner and operators, eventually, through an erasure plan, retention rules and AI/BI
gates that cover every column, because a new column cannot land unclassified. Contributors gain a
test that stops them at the schema change. That is cheaper than finding the column again in a
privacy review. Why now: it is the first entry of the backlog, and every later Layer 0 change adds
tables (`legal-entities`, `parties`, `issuance-series`, `audit-principal-shape`). With the registry
in place first, each of them classifies its own columns. Without it, each adds to a backlog of
unclassified columns.

Grounding:

- R12-1 (phase 3 research R12, data lifecycle, section 5): the closed list (fiscal document, ledger,
  supporting voucher, correspondence, contract evidence, party master, contact point, prospect,
  candidate, HR, consent evidence, suppression, operational log, security log, audit, file) and the
  subject link (which party or principal the column identifies, or none).
- R12 section 2.3: the retention ranges the classes must carry later; R12-2: the erasure plan walks
  the registry per subject (delete, pseudonymize, retain, held); R12-9 step 1: the registry is a
  precondition of the squash.
- R12 answers: R12-Q1 (fiscal classes kept indefinitely without a profile), R12-Q5 (free-text
  mentions listed for review, which needs free-text columns to be known), R12-Q8 (no database is
  upgraded across the squash).
- C12 carried recommendations: C12-1 (erasure by class), C12-3 (audit rows carry ids only), C12-4
  (squash rule split, owned by `migration-squash`).
- R11-9 and R11-Q8: custom fields carry a `data_class` of `normal`, `personal`, `sensitive` or
  `secret` (secret refused), and BI views exclude `sensitive` columns by default. `scope.md` Group 7
  names client notes, HR and banking as sensitive classes and credentials as always excluded.
- The pattern to generalise: `apps/web/features/dataExport/__tests__/manifest.integration.test.ts`
  walks every Drizzle table in `@/database/schema` and fails on a table or column the export
  manifest does not name. `apps/web/scripts/core/domainData/inventory.ts` does the same per table
  for seed, reset, trash and retention, and `encryptedColumn()` keeps a self-maintaining registry of
  encrypted columns.

## Scope

- In:
  - A registry module beside the schema that declares, for every column of every table exported by
    `@/database/schema`, a data class from the closed list as amended by decision 1, a sensitivity
    and a free-text flag (decision 4) and a subject link (decisions 5 and 11, A1 and A4), in the
    form of decision 2, and the upload references that no foreign key carries (A5).
  - A test on the manifest-test pattern that fails on any table or column missing from the registry,
    on any registry entry naming a table or column that does not exist, on any parent, state or
    subject link that does not resolve in the schema, on a `secret` column whose class is not
    `credential` (A3), and on an encrypted column that is neither `sensitive` nor `secret` (A8).
  - A consistency test between the registry and the export manifest: no column classed as a
    credential and no column of sensitivity `secret` is exported (true today: tokens, secrets and
    the Better Auth tables are excluded).
  - The classification of all 543 columns of today's 38 tables, using decisions 1 to 6 and 9 to 12
    and amendments A1, A2, A4 to A7, A11 and A12, with every column's assignment named in the
    appendix of `tasks.md` (A9).
  - Guidance: the database rule and the architecture map say that a schema change declares its
    columns in the registry, next to the existing export manifest and domain inventory duties.
- Out:
  - Every consumer of the registry: the pseudonymizing erasure (`party-erasure-retention`, R12-2),
    retention rules and disposal (R12-3), legal holds (R12-4), the DSR workflow (R12-5), the AI gate
    (`ai-assistance`), BI views (`reporting-bi`). The export manifest keeps its own allowlist; only
    the consistency test above links the two.
  - Retention durations or anchors per class: a class names a lifecycle; durations come from the
    profiles in R12-3.
  - Custom fields (`custom-fields`, R11-9), which do not exist yet (decision 7).
  - Re-pointing subject links to parties: `parties` does that when it replaces clients, contacts and
    leads (decision 5).
  - Any schema, migration or runtime behaviour change. The domain inventory's `retention` field
    stays as it is until R12-3 replaces it.
  - The squash rule split (C12-4), owned by `migration-squash`.

## Capabilities touched

- `data-classification` (new, `openspec/specs/data-classification/spec.md`). There is no capability
  spec for data export or erasure yet; this one states the registry invariant that they will build
  on (decision 8).

## Spec impact

- Added: "Every column declares a data class, a sensitivity, a free-text flag and a subject link";
  "A secret column is a credential"; "An encrypted column is sensitive or secret"; "A credential or
  secret column never travels in an export".
- Modified: none.
- Removed: none.
- Unchanged behaviour that must survive: the export archive's content (same tables and columns), the
  domain inventory's seed, reset, trash and retention decisions, and every runtime path. The
  registry is read only by tests in this change.

## Column check against the R12-1 list

I checked each column of the 38 tables (543 columns, read from the Drizzle schema objects) against
the sixteen classes. Most columns fit a class directly: clients and client contacts (party master,
contact point), leads (prospect), invoices and credit notes (fiscal document), payments and expenses
(supporting voucher), contracts and signatures (contract evidence), audit logs (audit), activity,
webhook delivery, data and report export records and object deletions (operational log), sessions'
IP and user agent, two-factor lock state and token last use (security log), and uploads (file).

These fit no class (counts leave out the structural columns of finding 1):

| Category                          | Columns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Count |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Credentials and bearer tokens     | `accounts`: `account_id`, `provider_id`, `access_token`, `refresh_token`, `id_token`, `access_token_expires_at`, `refresh_token_expires_at`, `scope`, `password`; `sessions.token`; `two_factors`: `secret`, `backup_codes`; `verifications`: `identifier`, `value`, `expires_at`; `api_tokens`: `token_hash`, `token_prefix`; `webhook_endpoints.secret`; `settings`: `stripe_secret_key`, `stripe_webhook_secret`, `smtp_pass`, `resend_api_key`, `backup_s3_access_key`, `backup_s3_secret_key`; `proposal_otps.code_hash`; `public_token` on `invoices`, `proposals`, `contracts`; `clients.portal_token`                                                                                                                                                                                                                                                                                                                                                                 | 29    |
| Instance and integration settings | `settings`: `default_currency`, `default_locale`, `default_timezone`, `payment_terms_days`, `proposal_validity_days`, `default_notes_invoice`, `default_invoice_footer`, `default_notes_proposal`, the four `*_prefix` and four `next_*_number` columns, `number_padding_width`, the six `late_fee_*` columns, `retention_trash_days`, `retention_financial_days`, `default_hourly_rate_cents`, `stripe_publishable_key`, `email_provider`, `smtp_host`, `smtp_port`, `smtp_user`, `smtp_secure`, `email_from_name`, `email_from_address`, `reminder_before_due_days`, `reminder_after_due_days`, `backup_destination`, `backup_cadence`, the three `backup_retention_*` columns, `backup_s3_bucket`, `backup_s3_region`, `backup_s3_endpoint`, `mcp_enabled`; all of `tax_rates` and `templates`; `webhook_endpoints` (except `secret`); `api_tokens` `name`, `scopes`, `created_by_user_id`, `expires_at`, `revoked_at`; `organizations` `name`, `slug`, `logo`, `metadata` | 71    |
| Principals (workforce users)      | `users`: `name`, `email`, `email_verified`, `image`, `two_factor_enabled`, `must_change_password`; `members`: `user_id`, `organization_id`, `role`; `invitations`: `email`, `organization_id`, `inviter_id`, `role`, `status`, `expires_at`. HR is the nearest class, but a freelancer's own account is not an HR record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 15    |
| The instance's own business       | `settings`: the twelve `business_*` columns (name, email, phone, website, tax ID, logo, address), `payment_iban`, `payment_bank_name`, `payment_instructions`. Party master would fit if the own business were a party, which it is not until `legal-entities` and `parties` land                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 15    |
| Work records                      | `projects`: `name`, `description`, `status`, `currency`, `budget_cents`, `hourly_rate_cents`, `start_date`, `end_date`; `tasks`: `title`, `description`, `status`, `priority`, `due_at`, `completed_at`, `position`, `hourly_rate_cents`; `time_entries`: `started_at`, `ended_at`, `duration_seconds`, `billable`, `hourly_rate_override_cents`, `hourly_rate_snapshot_cents`, `description`, `source`, `user_id`, `invoiced_in_id`; `recurring_invoices`: `name`, `status`, `cadence`, `cadence_day`, `next_run_at`, `last_run_at`, `end_after_count`, `end_by_date`, `occurrences_generated`, `auto_send`, `currency`, `line_items_blueprint`, `included_hours`, `overage_rate_cents`, `notes`. R12 places time and attendance under HR (R3 packs); a freelancer's billable time is not attendance                                                                                                                                                                         | 41    |
| Quotes and proposals              | `proposals`: `number`, `status`, `currency`, the discount, subtotal, tax and total columns (seven), `valid_until`, `notes`, `issued_at`, `locked_at`, `responded_at`, `responded_ip`, `rejection_reason`. A sent proposal is correspondence (German commercial letters), an accepted one is contract evidence, and in Portugal a customer-facing quote is a fiscal document (D13): the class depends on the state and the entity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 17    |
| Recipient engagement tracking     | `invoices`: `first_viewed_at`, `last_viewed_at`, `view_count`, `last_reminder_sent_at`; `proposals`: `first_viewed_at`, `last_viewed_at`, `view_count`. These are behavioural data about the recipient, not document content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 7     |

`last_reminder_sent_at` is listed with the engagement columns above, but it is not recipient
behaviour (A2): `claimReminder` in `apps/web/features/invoices/jobs.ts` sets it to now and reads it
only as a once-per-UTC-day claim, together with `paid_at` and `deleted_at`, before a reminder goes
out. It is the business's own dunning state on the invoice; the evidence of each reminder is the
`email_logs` row (correspondence) and the `invoice.reminder_sent` audit row. Its only other readers
are the export manifest and the queue round-trip integration test. It inherits the invoice class, so
six columns are engagement tracking.

Total: 195 columns listed, 194 without a class once A2 applies. Five further findings are not "no
class", but the registry has to answer them:

1. **Structural columns.** `id`, `created_at`, `updated_at`, `deleted_at`, positions and foreign
   keys have no class of their own; they take the class of their row (decision 2).
2. **Row-dependent classes (40 columns).** All 22 columns of `line_items` belong to a proposal,
   invoice or credit note depending on which parent key is set. The 10 columns of `attachments`
   follow a client, project, invoice or expense. The 8 columns of `uploads` follow whatever row
   references the file (an invoice PDF is a fiscal document, a receipt a supporting voucher, an
   avatar party master, the logo instance identity). So `file` names a storage kind, not a lifecycle
   (decision 3). Contracts in `draft` are not yet contract evidence.
3. **Two classes fit.** `email_logs` (recipient, subject, status, provider message id, error) is
   either correspondence (evidence that a document or reminder was sent, six years in Germany) or an
   operational log (months). The retention differs by years (decision 6).
4. **Indeterminate subject.** `activity_logs.message_args`, `audit_logs.metadata`,
   `report_exports.filters`, `contracts.blocks` and `templates.blocks` are JSONB that may name any
   party; no foreign-key path leads to the subject (decision 5). `webhook_deliveries.payload` names
   no party: the allowlist in `apps/web/features/webhooks/services/payload.ts` sends record ids and
   scalar facts only, so its subject is reachable only through those ids (A11).
   `webhook_deliveries.attempts` records the attempt number, time, status code and outcome only
   (A12).
5. **A second axis the list does not carry.** `clients.notes` and `clients.name` share the party
   master class, yet only the notes are "sensitive" in `scope.md` Group 7; `payment_iban` is
   banking, sensitive under any class. R11-9 calls `normal`, `personal`, `sensitive`, `secret` a
   "data class" too. Lifecycle (what erasure and retention need) and sensitivity (what AI, BI and
   MCP need) are different axes, and the free-text columns R12-Q5 needs (`notes`, `description`,
   `reason`, `title` on fifteen tables) are a third attribute (decision 4).

## Decisions

The owner accepted all eight recommended answers with three amendments (owner decisions phase 5,
section `data-class-registry`, 2026-11-28).

1. **Classes.** The closed list gains `credential`, `configuration`, `principal`, `work record` and
   `quote`. Recipient view tracking is `operational log` with the recipient as subject.
2. **Declaration form.** Each table declares a default class and subject; every column is still
   named, inheriting the default or overriding it. A new column never inherits silently.
3. **Row-dependent classes.** `line_items`, `attachments`, `uploads` and document states resolve
   from the parent row through a named foreign key; uploads resolve from the referencing column.
   `file` is a storage marker, not a lifecycle, so it leaves the class list.
4. **Sensitivity and free text.** Each column also declares a `sensitivity` (`normal`, `personal`,
   `sensitive`, `secret`) and a `freeText` flag.
5. **Subject links.** A subject link is a stable kind (`party`, `principal`, `none`, `indirect`)
   plus a checked foreign-key path that today ends at `clients`, `client_contacts`, `leads` or
   `users`. `parties` re-points the paths.
6. **Assignments.** `email_logs` is correspondence; `time_entries` is a work record; the instance's
   own business details in `settings` are party master with no subject; `payments` is a supporting
   voucher.
7. **Custom fields.** No code; the spec's Known limits records the gap and `custom-fields` extends
   the registry.
8. **Storage and spec.** The registry is a TypeScript module beside the schema, and a new
   `data-classification` capability spec states it.

- **A1.** Subject links also support identification by value, for columns and polymorphic references
  that no foreign key resolves to the person: at least the `contract_signatures` signer columns, the
  `email_logs` recipient columns, `proposal_otps.email` and `invitations.email`.
- **A2.** `invoices.last_reminder_sent_at` inherits the invoice class, not `operational log`.
  Checked in the column check above: the reminder job uses it as its own once-a-day claim.
- **A3.** Sensitivity `secret` implies class `credential`, enforced by a test; the export
  consistency test covers both credential classes and secret sensitivity.

The owner accepted the plan review (owner decisions phase 5, section `data-class-registry`, "Plan
review", 2026-11-28) with the recommended answers to questions 9 and 10 and six amendments, applied
before any task is implemented.

9. **Draft documents.** A draft invoice or draft contract is `work record`; a draft proposal stays
   `quote`. Known limit: a draft already claims its number (GAP-12) until `issuance-series`.
10. **Free-text notes about a person.** `leads.notes` is `sensitive`, like `clients.notes`; the
    document notes (`invoices.notes`, `proposals.notes`, `payments.notes`) are `personal`.

- **A4.** `subject` accepts the same inherited forms as `class` (`fromParent`,
  `fromReferencingColumn`), so `line_items`, `attachments` and `uploads` declare it.
- **A5.** The registry declares the upload references that have no foreign key: `users.image`, which
  holds the upload's storage key and carries `storage: "file"`, and the `uploadId` of image blocks
  in `templates.blocks` and `contracts.blocks`. Checked: `readUploadReferences` in
  `apps/web/lib/storage/objectDeletions.ts` names exactly these two (`users.image = uploads.path`
  and `jsonb_path_query(blocks, 'lax $.**.uploadId')` over `templates` and `contracts`). Known
  limit: nothing tests that the registry's list agrees with that file.
- **A6.** An `audit_logs` polymorphic target may name no table. The target values come from every
  writer of `audit_logs`: `writeAudit` call sites, direct `insert(auditLogs)` calls, the raw SQL
  insert of `apps/web/scripts/core/keyRotation/audit.ts`, and the values passed dynamically
  (attachment parents, document email types, MCP tool targets, export scopes). Checked: 27 values,
  of which `instance`, `report` and `team_invitation` name no table (`team_invitation` rows carry no
  target id, because the invitation id is a bearer credential). Known limit: the column is text, so
  the test cannot prove the list complete.
- **A7.** Sensitivity `personal` for `audit_logs.metadata`, `data_exports.filename`,
  `data_exports.storage_key`, `object_deletions.key`, `email_logs.error_message` and
  `leads.company`. Checked: the senders write the provider's error message into
  `email_logs.error_message`, which can quote the recipient address; a client export's filename and
  storage key carry the client's name. Audit metadata carries file names (`attachment.added`,
  `attachment.removed`), emails (`auth.login.failed` at the password stage,
  `auth.password_reset.email_requested`, `auth.password_reset.cli_issued`, `team.member.invited`,
  `team.invitation.canceled`, `contract.signed`, `proposal.accepted`, `proposal.rejected`), a
  person's name (`auth.password_reset.cli_issued`) and free text a person typed (the termination
  reason of `contract.terminated`, the search filter of `expense.exported`), against C12-3; task 4
  registers that as a gap owned by `audit-principal-shape`. Checked: every writer of `audit_logs`,
  that is the `writeAudit` call sites and their wrappers, the direct inserts in
  `apps/web/features/trash/purge.ts`, `apps/web/features/dataExport/systemWrites.ts` and
  `apps/web/scripts/reset-password.ts`, `writeOperationalAudit` and the raw insert of
  `apps/web/scripts/core/keyRotation/audit.ts`. No other metadata carries a person's data: MCP tool
  calls record a search only as having been made, and report file names are a slug and a date.
- **A8.** The test fails when a column returned by `getEncryptedColumns()` is neither `sensitive`
  nor `secret`. Checked: today these are `clients.notes`, `settings.payment_iban`, the six
  `settings` credentials and `webhook_endpoints.secret`, all `sensitive` or `secret` in the
  appendix.
- **A9.** The appendix of `tasks.md` names every column with its assignment.

The owner accepted the plan amendment review (owner decisions phase 5, section
`data-class-registry`, "Plan amendment review", 2026-11-29) with the recommended answers to
questions 11 and 12 and one amendment.

11. **Recipients who are principals.** A `byValue` subject declares the kinds its value may
    identify; the `email_logs` recipient columns declare both `party` and `principal`, because
    `apps/web/features/team/invitationEmail.ts` also writes `email_logs` rows, with no
    `document_type`, whose recipient is an invited workforce user.
12. **The organization logo.** `organizations.logo` carries `storage: "file"` and no upload
    reference: `readUploadReferences` in `apps/web/lib/storage/objectDeletions.ts` counts no upload
    reference for the logo (A13). The column holds the storage key of the upload that
    `settings.business_logo_upload_id` references, written by
    `apps/web/features/settings/business/mutations.ts`.

- **A10.** Known limit: a name column never identifies a subject by value on its own
  (`email_logs.recipient_name`, `contract_signatures.signer_name`); a consumer matches on the email
  column.

The owner accepted the task 1 review (owner decisions phase 5, section `data-class-registry`, "Task
1 review", 2026-11-29) with five amendments, applied in one follow-up commit of task 1 before
task 2.

- **A11.** `webhook_deliveries.payload` keeps subject `indirect` and takes sensitivity `normal`: the
  allowlist in `apps/web/features/webhooks/services/payload.ts` (`WEBHOOK_PAYLOAD_FIELDS`, read by
  `buildWebhookPayload`) sends record ids and scalar facts only, and the test delivery sends an
  empty `data`. A registry comment ties the classification to that allowlist.
- **A12.** `webhook_deliveries.attempts` inherits the table default (`operationalLog`, sensitivity
  `normal`, subject none): `recordAttempt` in `apps/web/features/webhooks/delivery.ts` stores the
  attempt number, time, status code and outcome only.
- **A13.** Decision 12 is reworded: `apps/web/lib/storage/objectDeletions.ts` counts no upload
  reference for the logo.
- **A14.** The registry test's mock of `@/lib/config/env` throws on any key other than
  `REMIT_ENCRYPTION_KEY`, and a test case proves it, so a schema module that starts reading another
  env value at load fails the test instead of reading `undefined`.
- **A15.** The group-label comments of `apps/web/database/dataClasses/settings.ts` are removed;
  comments that explain a non-obvious choice stay (`.agents/rules/comments.md`).

The owner accepted one amendment found while implementing task 2 (2026-11-30).

- **A16.** `contract_signatures.consent_text` takes sensitivity `personal`: `getContractConsentText`
  in `apps/web/features/contracts/publicQueries.ts` fills the issuer's `settings.businessName`,
  which the registry declares `personal`.

The owner accepted one amendment from the task 2 review (2026-11-30).

- **A17.** `leads.source` takes sensitivity `personal` and free text, and `client_contacts.role`
  stays `normal` with free text: both are typed freely (`optionalTextSchema` in
  `apps/web/features/leads/schemas.ts` and `apps/web/features/clients/schemas.ts`), and a lead's
  referral source can name the person who referred it.

The owner decided one amendment from the task 4 third review (2026-12-01).

- **A18.** `audit_logs.metadata` is declared free text, keeping subject `indirect` and sensitivity
  `personal`: events copy free text a person typed into it, the termination reason of
  `contract.terminated` (`contracts.termination_reason`, itself free text) and the search filter of
  `expense.exported` (A7).

The owner decided one amendment from the task 4 final review (2026-12-01).

- **A19.** `activity_logs.message_args` is declared free text, keeping subject `indirect` and
  sensitivity `personal`: `contract.signed` copies the contract title into it (`contracts.title`,
  itself free text); the other events copy client, project and retainer names, the lead's display
  name (its name, company or email, `formatLeadName`), the expense category, the project status,
  document numbers and figures, none of them free text.

## Gate 1

approved
