# Data classification

Every column of every table names what kind of record it is, how sensitive it is, whether it holds
typed text and whose data it is. Contributors declare it at the schema change, and a test refuses a
table or column that is not declared. Only its test reads the registry; erasure, export, retention,
AI exclusion and BI views are its intended readers (`openspec/backlog.md`).

## Status

verified

## Requirements

### Requirement: Every column declares a data class, a sensitivity, a free-text flag and a subject link

The system SHALL declare, in `apps/web/database/dataClasses/`, every table exported by
`@/database/schema` and every column of it, each column with a sensitivity and a free-text flag and
with a class and a subject taken from its table or overridden on the column, and every link the
declaration names SHALL resolve in the schema.

#### Scenario: A column or a table is not declared

- WHEN a schema table gains a column the registry does not name, or the schema gains a table the
  registry does not declare
- THEN the test fails and names the column or the table

#### Scenario: The registry names what the schema lacks

- WHEN a declaration names a column or a table the schema does not have
- THEN the test fails and names it

#### Scenario: An inherited class or subject does not resolve

- WHEN a `fromParent` property in a table's class or subject is not a foreign key of the table, or
  points at a table the registry does not declare
- THEN the test fails

#### Scenario: A subject path does not reach a root of its kind

- WHEN a hop of a subject path is not a foreign key into a declared table, the path ends at a table
  that is not a root of its kind, or a table that is not a root declares an empty path
- THEN the test fails

#### Scenario: A by-value, polymorphic or state rule names a missing column or value

- WHEN a by-value subject, a polymorphic type or id column, or a state rule names a column the table
  lacks, a by-value subject names no kind, a polymorphic target names a table the schema lacks, or
  an enum value of a polymorphic type column or a state column is not mapped
- THEN the test fails

#### Scenario: An upload reference does not resolve

- WHEN `uploads` does not take its class and subject from the referencing column, a foreign key into
  `uploads.id` comes from an undeclared column or from a table that also takes its class from the
  referencing column, a `storageKey` reference is not a text column carrying `storage: "file"`, or a
  `blockUploadIds` reference is not a `jsonb` column
- THEN the test fails

Enforced by: `apps/web/database/__tests__/dataClasses.test.ts`

### Requirement: A secret column is a credential

The system SHALL class every column of sensitivity `secret` as `credential` in every state of its
row.

#### Scenario: A secret column with another class

- WHEN a column is declared `secret` and a class it resolves to (its own class, or else its table's
  default class and the class of each state of its table) is not `credential`
- THEN the test fails and names the column

#### Scenario: A secret column whose class comes from another row

- WHEN a column is declared `secret` in a table that takes its class from a parent row or from the
  referencing column, and the column does not override its class with `credential`
- THEN the test fails, because no row-free check can prove the inherited class is a credential

Enforced by: `apps/web/database/__tests__/dataClasses.test.ts`

### Requirement: An encrypted column is sensitive or secret

The system SHALL declare every column built with `encryptedColumn()` with sensitivity `sensitive` or
`secret`.

#### Scenario: An encrypted column declared below sensitive

- WHEN a column that `getEncryptedColumns()` returns is declared `normal` or `personal`
- THEN the test fails and names the column

#### Scenario: An encrypted column of a declared table is not declared

- WHEN `getEncryptedColumns()` returns a column of a declared table that the declaration does not
  name
- THEN the test fails and names the column

Enforced by: `apps/web/database/__tests__/dataClasses.test.ts`

### Requirement: A credential or secret column never travels in an export

The system SHALL include in a data export, for every export scope, no column classed `credential` in
any state of its row and no column of sensitivity `secret`.

#### Scenario: The export manifest includes a credential

- WHEN `getExportTables` includes, for the `instance` or the `client` scope, a column that resolves
  to `credential` (its own class, or else its table's default class or the class of any state of its
  table)
- THEN the test fails and names the column

#### Scenario: The export manifest includes a secret column

- WHEN `getExportTables` includes, for either scope, a column declared `secret`
- THEN the test fails and names the column

Enforced by: `apps/web/database/__tests__/dataClasses.test.ts`

## How it works

`apps/web/database/dataClasses/types.ts` holds the vocabulary: the closed list of lifecycle classes,
the four sensitivities, the subject link forms and the subject roots of each kind. Each schema file
that defines tables under `apps/web/database/schema/` has a module of the same base name, and
`apps/web/database/dataClasses/index.ts` merges them into `dataClassRegistry`, keyed by SQL table
name, with columns keyed by Drizzle property as the export manifest keys them. Each module
`satisfies TableDeclaration<ColumnKey<typeof table>>`, so `pnpm typecheck` also rejects a missing or
misspelt column. The modules import their tables as types only, so the registry loads without
`apps/web/lib/config/env.ts`.

A table declares a default class and subject, optionally a `states` rule that picks the class from
an enum column, and every column. A column states `sensitivity` and `freeText` always, and `class`
or `subject` only to override the table. A class or subject may come from another row: `fromParent`
names the foreign keys of the parent rows, and `fromReferencingColumn`, which only `uploads` uses,
takes them from the column that references the upload. An object-storage key carries
`storage: "file"`; a column that references an upload no foreign key references carries
`uploadReference` (D10).

A subject link follows a foreign-key path to a root (`party` or `principal`), names the kinds a
value identifies (`byValue`), maps a type column to target tables (`polymorphic`), or says `none` or
`indirect` (a value, such as a JSON payload or Better Auth's encoded identifier, that may name
anyone). A `null` polymorphic target names no table, and the link then identifies no subject.

`apps/web/database/__tests__/dataClasses.test.ts` runs in the web `node` project, so `pnpm test`,
`pnpm check` and `vitest related` reach it at every schema change. It stubs
`apps/web/lib/config/env.ts` with the encryption key alone, the one value
`apps/web/database/schema/helpers.ts` reads when the schema loads; reading any other key throws.
Each check is a function of the registry, the schema tables, the encrypted-column list or the export
tables, and a fixture in the same file proves each one fails. A column whose class comes from
another row has no class a check can resolve without rows: the export check reads its sensitivity
alone.

The export manifest (`apps/web/features/dataExport/services/exportManifest.ts`) keeps its own
allowlist; the export check is the only link between the two.

## Decisions

### D1: Lifecycle, sensitivity and free text are separate axes

The class names a lifecycle, which erasure and retention need; the sensitivity (`normal`,
`personal`, `sensitive`, `secret`) is what AI, BI and the export need; the free-text flag lists the
columns that may mention anyone. `clients.name` and `clients.notes` share a class but not a
sensitivity, and `settings.paymentIban` is sensitive under any class. Rejected: one list carrying
both, which forces either a class per sensitivity or a sensitivity per class.

### D2: A table default, and every column named

Each table declares its default class and subject, and every column is still named, inheriting the
default or overriding it, so a new column never inherits silently. Rejected: a full declaration on
every column, which buries the few overrides; an implicit default for unnamed columns, which lets a
new column land unclassified.

### D3: Row-dependent classes resolve from the parent row

`line_items` and `attachments` take class and subject from their parent row, `uploads` from the
column that references the upload, and a document's state picks its class: a draft invoice or draft
contract is `workRecord`, a draft proposal stays `quote`. File storage is a marker on the column,
not a class. Rejected: a `file` class, which names a storage kind, not a lifecycle, since an invoice
PDF and a receipt follow their documents.

### D4: Subject links point at today's subject roots

A subject, when a row has one, is a `party` or a `principal`, reached through a checked foreign-key
path that ends at `clients`, `client_contacts` or `leads` for a party and at `users` for a
principal. A value that no foreign key resolves to a person, such as a signer's or a recipient's
email, is a `byValue` subject that names the kinds it may identify. Rejected: free-form subject
descriptions, which no test can check.

### D5: A TypeScript module beside the schema, tested in the unit project

The registry is code beside the schema, typed against each table. Its test runs without a database,
where contributors hit it at the schema change. Rejected: running beside the export manifest test in
the integration project, which needs the test Postgres and which `pnpm test`, `pnpm check` and
`vitest related` never run.

### D6: The class list extends R12-1 with the classes its columns lacked

The closed list is the R12-1 list without `file` (D3), plus `credential`, `configuration`,
`principal`, `workRecord` and `quote`: bearer tokens and secrets, instance and integration settings,
workforce users, billable work and draft proposals fit no R12-1 class. Recipient view tracking
(`first_viewed_at`, `last_viewed_at` and `view_count` on invoices and proposals) is `operationalLog`
with the document's subject, the recipient: it records the recipient's behaviour, not the document's
content. Rejected: the R12-1 list as it stands, under which those columns had no class; `hr` for
workforce users and billable time, since a freelancer's own account is not an HR record and billable
time is not attendance.

### D7: Email logs are correspondence, and the reminder claim stays with the invoice

`email_logs` is `correspondence`: each row records a send of a document, a reminder or an
invitation, and its outcome. `invoices.last_reminder_sent_at` inherits the invoice's class:
`claimReminder` in `apps/web/features/invoices/jobs.ts` reads it only as the reminder job's
once-a-day claim, so it is the business's own dunning state, and each reminder is recorded by its
`email_logs` row and its `invoice.reminder_sent` audit row. Rejected: `operationalLog` for
`email_logs`, a lifecycle of months where the record of a document's send is kept for years, and for
`invoices.last_reminder_sent_at`, which records no recipient behaviour.

### D8: The instance's own business details are party master with no subject

The `business_*` columns of `settings`, and its `payment_iban`, `payment_bank_name` and
`payment_instructions`, override the table's `configuration` class with `partyMaster` and keep its
subject `none`: they are a business's master data, but the instance's own business is not a party
row any foreign key could lead to. Rejected: a `party` subject, since no party row exists for the
instance's own business until `legal-entities` and `parties` land.

### D9: Lead notes are sensitive like client notes, document notes are personal

`leads.notes` is `sensitive`, like `clients.notes`; the document notes (`invoices.notes`,
`proposals.notes`, `payments.notes`) are `personal`, as the other typed text on those documents is
(`proposals.rejection_reason`, `payments.reference`). Client notes are free text a freelancer keeps
about a person, which the product names a sensitive class, and a lead's notes are the same kind of
notes about a person. Rejected: `personal` for `leads.notes`, which classes notes about a prospect
lower than the same kind of notes about a client.

### D10: The organization logo is a file with no upload reference

`organizations.logo` carries `storage: "file"` and no `uploadReference`:
`apps/web/features/settings/business/mutations.ts` writes into it the storage key of the upload that
`settings.business_logo_upload_id` already references by foreign key, and `readUploadReferences` in
`apps/web/lib/storage/objectDeletions.ts` counts no upload reference for it. Rejected: a
`storageKey` upload reference on the logo, which gives the upload a second referencing column that
`readUploadReferences` does not count.

### D11: Free text is what a person types outside a closed set

A column a person types outside a closed set is free text, so a name or a category a person chooses
is free text: `projects.name`, `recurring_invoices.name`, `templates.name`, `api_tokens.name`,
`tax_rates.name`, `expenses.category`, `leads.source`, `client_contacts.role`, `line_items.unit` and
`uploads.filename`, beside the notes, reasons, titles and descriptions. `activity_logs.message_args`
is free text because some entries copy typed text into it, and `audit_logs.metadata` is not, because
its catalog holds ids, counts, flags and closed values (`openspec/specs/audit-trail/spec.md`): an
entry names a row whose name a person typed, such as an API token, by its id, never by that name,
and records an expense category filter only as set. A person's or a business's own identity fields,
and the business's own bank name (`settings.payment_bank_name`), are not: they are `personal` or
`sensitive` already. A value with a technical format is not free text either: the document number
prefixes, the SMTP, S3 backup and Stripe publishable-key settings, `webhook_endpoints.url`, and the
filesystem paths and archive locations a host command records, which `audit_logs.metadata` keeps (a
restore's `archivePath` and `snapshotPath`, a backup's `archive`, a key rotation's `backupPath`).
Rejected: flagging only long-form text such as notes, under which a project named after a person
escapes the flag.

## Known limits

- GAP-90: Custom fields are not covered; `custom-fields` extends the registry.
- GAP-91: Per-row resolution of `fromParent`, `fromReferencingColumn`, `states`, polymorphic and
  by-value subjects belongs to the consumers, none of which exist yet.
- GAP-12: A draft invoice or draft contract is `workRecord`, yet a draft invoice already claims its
  number until `issuance-series`.
- GAP-92: The Portuguese customer-facing quote is a fiscal document only once `legal-entities` gives
  the registry an entity regime.
- GAP-93: Subject roots are today's tables (`clients`, `client_contacts`, `leads`, `users`) until
  `parties` re-points the paths.
- GAP-94: `verifications` is `indirect`: Better Auth encodes the identifier per flow.
- GAP-95: A name column never identifies a subject by value on its own (`email_logs.recipient_name`,
  `contract_signatures.signer_name`); a consumer matches on the email column.
- GAP-96: Nothing tests that the registry's upload references without a foreign key agree with
  `readUploadReferences` in `apps/web/lib/storage/objectDeletions.ts`.
- GAP-97: `audit_logs.target_entity_type` is text, so the test cannot prove the polymorphic target
  list complete; a writer that passes a new value is caught only by review.
- GAP-26: `leads.notes` is `sensitive` and stored in plaintext, while `clients.notes` is encrypted.
- GAP-98: Sensitivity does not imply encryption: the test requires every encrypted column to be
  `sensitive` or `secret`, not the reverse; `settings.paymentBankName` and
  `settings.paymentInstructions` are `sensitive` and stored in plaintext.
