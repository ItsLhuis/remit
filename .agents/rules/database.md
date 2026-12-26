# Database Rules

## Schema file organization

- Create one schema file per domain in `apps/web/database/schema/` and export it from
  `apps/web/database/schema/index.ts`.
- Database schema files import Drizzle column builders first, then Drizzle helpers such as
  `relations` or `sql`, then relative enum/helper/table imports.
- Define table constants before relation constants.
- Large domain tables group columns with blank lines and short section comments when the domain has
  clear sections, such as business profile, locale, invoicing, payments, email, reminders, and
  backups.
- Keep table option arrays dense and ordered by purpose: indexes first, then checks/constraints.

## Columns and tables

- Table names are snake_case.
- TypeScript column properties are camelCase and map to snake_case database column names.
- Use `uuid(...).primaryKey().defaultRandom()` for new domain table IDs unless the table is owned by
  an external library schema that requires a different shape.
- Use `timestamp(..., { withTimezone: true, mode: "date" })` for timestamp columns.
- Spread `timestamps` from `@/database/schema/helpers` on normal domain tables instead of redefining
  `createdAt` and `updatedAt`.
- Domain entities are soft-deleted by default: spread `softDelete` from `@/database/schema/helpers`;
  a domain table that hard-deletes says why in a comment, as
  `apps/web/database/schema/attachments.ts` does.
- Do not add `tenantId` columns or row-level tenancy.

## Data classes

A schema change declares every new table and column in `apps/web/database/dataClasses/`, in the
module named after its schema file: a data class, a sensitivity, a free-text flag and a subject
link, as `openspec/specs/data-classification/spec.md` states.
`apps/web/database/__tests__/dataClasses.test.ts` fails on a table or column the registry does not
declare.

- A column a person types outside a closed set declares `freeText: true`: a name, a category, a
  unit, a file name, a note, a reason, or a JSON value that carries typed text
  (`activity_logs.message_args`). A person's or a business's own identity fields (a name, an email,
  an address) and the business's own bank name (`settings.paymentBankName`) stay `freeText: false`:
  they are `personal` or `sensitive` already. A value with a technical format is not free text: a
  document number prefix, the SMTP, S3 backup and Stripe publishable-key settings, and
  `webhook_endpoints.url`.
- A column is `personal` when it names or describes a person: identity and contact fields, a note or
  a reason on a document or a payment, a payment reference, a file name or a storage key built from
  one, and text filled in from a `personal` column. It is `sensitive` when it holds notes kept about
  a person (`clients.notes`, `leads.notes`) or the business's own bank and payment details in
  `settings`, and every `encryptedColumn()` is `sensitive` or `secret`.
- A column that holds an object-storage key carries `storage: "file"`. A column that references an
  upload without a foreign key into `uploads.id` carries `uploadReference`, only when
  `readUploadReferences` in `apps/web/lib/storage/objectDeletions.ts` counts it: `storageKey` on a
  text column that also carries `storage: "file"`, or `blockUploadIds` on a `jsonb` column of
  blocks.

## Foreign keys

Foreign key `onDelete` behavior follows the relationship semantics, not a single global default:

- Use `{ onDelete: "cascade" }` for owned child rows that should disappear with the parent, such as
  auth sessions/accounts tied to users.
- Use `{ onDelete: "set null" }` for optional business references that should preserve the record,
  such as invoices pointing to clients, projects, proposals, recurring invoices, templates, or
  uploads.
- Match the nearest existing table in the same domain before choosing behavior.

A table with both a project and a client parent needs the composite foreign key to
`uq_projects_id_client_id` (hand-written, as
`apps/web/drizzle/migrations/0002_document_parent_agreement.sql` shows for
`fk_<table>_project_client`), a `chk_<table>_project_requires_client` check and, when the table
already holds rows, a backfill of them first (a requirement, not shown by those files);
`apps/web/database/__tests__/documentParentage.integration.test.ts` shows the behaviour.

## Indexes and checks

Every foreign key used in joins should have an index declared in the table options array unless the
local schema has a deliberate reason not to. Frequent `WHERE` and `ORDER BY` columns should also be
indexed.

Use named checks for domain invariants and keep check names prefixed with `chk_<table>_...`:

```ts
check("chk_invoices_view_count", sql`${table.viewCount} >= 0`)
```

## Money

An amount is a `bigint` in the minor unit that ISO 4217 gives its currency, and its column name ends
in `_cents` whatever the currency. Declare it with `amountColumn`
(`apps/web/database/schema/helpers.ts`), never with the `bigint` of Drizzle, which reads an amount
past 2^53 as the nearest number instead of failing
(`apps/web/database/__tests__/amountColumns.test.ts`). No column that holds money is floating point.

The other values that money is computed from are `numeric`:

| Value                           | Type             | Unit                        |
| ------------------------------- | ---------------- | --------------------------- |
| Unit price                      | `numeric(28,10)` | Major units of the currency |
| Quantity                        | `numeric(20,6)`  | The unit the line names     |
| Percentage, a markup included   | `numeric(9,6)`   | Percent: 23 is 23 %         |
| Exchange rate                   | `numeric(28,12)` | A ratio                     |
| Factor between units of measure | `numeric(28,12)` | A ratio (no column yet)     |
| Fixed tax for each unit         | `numeric(28,10)` | Major units (no column yet) |

A new `numeric` column joins the list in `apps/web/database/__tests__/decimalColumns.test.ts`, which
keeps the limits of a form and of its column the same. In a `jsonb` column these values are decimal
strings, and the schema that reads the column checks their limits.

**Which currency an amount is in.** A row with a `currency` holds amounts in it. Any other amount
takes the currency of one record, and nothing falls back further than this:

- a line from its document, a task and a time entry from their project;
- the rate of a client from the client, or from the instance default when the client has no
  currency;
- the amounts of `settings` from the instance default.

**Sums and comparisons in SQL.** Group a sum by currency. It has no column to check it, so one that
decides or stores something names `readStoredAmount` (`apps/web/database/storedAmount.ts`) in its
`mapWith`. One that is only shown may be the nearest number, and says why in a comment, as
`apps/web/features/clients/queryFragments.ts` does. Sort and filter rows of several currencies by
`toMajorUnitsSql(amount, currency)` (`apps/web/database/majorUnits.ts`), never by the stored
integer.

**Writes that depend on a currency.** A transaction that changes the currency of the settings, a
client or a project, or that stores an amount whose currency or rate comes from one of them, first
locks the rows it reads that from. `apps/web/database/projectLock.ts` has the helpers and states the
order: settings, client, project, task and time entry, and by id within a table. In another order
two transactions can wait for each other, and without the lock a rate read in one currency can be
stored in another. Of these writes, only the late-fee sweep
(`apps/web/features/invoices/lateFees.ts`) reads the settings without that lock: one statement reads
the fee with its currency, and a fee with an amount in it is charged only on invoices in that
currency.

An amount that takes its currency from a record that changes keeps the number that was typed, in the
same transaction, or the whole change is refused. `rescaleStoredAmount` gives `null` for an amount
that is not set and `undefined` for one that the new currency cannot hold. Refuse the write on
`undefined`: Drizzle drops it from `.set()`, so the old integer would stay under the new currency. A
new amount column on `settings`, `clients`, `projects` or `tasks` joins
`apps/web/features/setup/services/planDefaultCurrencyChange.ts` or
`apps/web/features/projects/services/planCurrencyMoves.ts`, and the write that uses it. Their lists
are written by hand, and no test fails when a column is missing.

How amounts are computed, typed and shown is in `money-and-dates.md`.

## Migrations

After any schema change, run `pnpm database:generate` to create a migration file. Never edit
generated migration output. Hand-written SQL migrations exist only for what Drizzle cannot express,
each states why in its header, as `apps/web/drizzle/migrations/0001_insert_only_guards.sql` does,
and the squash before the schema freeze, which the owner schedules, must recreate them unchanged. Do
not run `pnpm database:migrate` without confirming the target environment first.

## Insert-only tables

These tables are evidence. Triggers that call `insert_only_guard()`
(`apps/web/drizzle/migrations/0001_insert_only_guards.sql`) refuse UPDATE, DELETE and TRUNCATE on
them, for every role:

- `audit_logs`, guarded by `0015_reshape_audit_logs.sql`; `0018_stamp_audit_log_inserts.sql`
  overwrites each row's `tx_id` and `created_at` with the inserting transaction's
  (`apps/web/lib/audit/__tests__/contractMigration.integration.test.ts`).
- `contract_signatures`, guarded by `0001_insert_only_guards.sql`, whose one sanctioned update sets
  `signed_pdf_upload_id` once
  (`apps/web/features/contracts/__tests__/signedPdfGuard.integration.test.ts`).
- `audit_seals` and `audit_sealed_rows`, guarded by `0020_guard_audit_seals.sql`
  (`apps/web/features/auditChain/__tests__/sealer.integration.test.ts`).
- `evidence_checkpoints` and `audit_signing_keys`, guarded by `0023_guard_evidence_checkpoints.sql`
  (`apps/web/features/auditChain/__tests__/checkpoint.integration.test.ts`).

No migration or script lifts the guards on the audit and chain tables, with `DISABLE TRIGGER`,
`session_replication_role` or anything else: a reshape copies the rows into a new table and swaps it
in, as `0015_reshape_audit_logs.sql` does, and a reset or a reseed keeps every one of them
(`apps/web/scripts/core/domainData/inventory.ts`). Only `contract_signatures` has its guard lifted,
inside the transaction of an operator's reset or reseed
(`apps/web/scripts/core/domainData/deleteDomainRows.ts`). An id an audit or chain row holds carries
no foreign key, so the row outlives what it names (`apps/web/database/schema/auditLogs.ts`). A new
insert-only table gets the three triggers in a hand-written migration that names only its own
tables, and its schema file says it is insert-only, as `apps/web/database/schema/auditSeals.ts`
does.

## Database access

Import the database instance as `database` from `@/database`. Feature code does not instantiate
Drizzle or `postgres` directly.

Database access belongs in:

- `features/<feature>/queries.ts` for reads.
- `features/<feature>/mutations.ts` for writes.
- Explicit operational scripts under `apps/web/scripts/` when the operation is not part of the web
  app.

Do not move Drizzle operations into `features/<feature>/services/`. Services stay pure and receive
database rows as ordinary typed input.

## Reusable persistence helpers

Do not create generic upsert/update helpers just because several settings mutations look similar.
Only extract persistence helpers when return columns, no-op behavior, error mapping, audit behavior,
and transaction semantics are identical.

If a helper requires broad generic Drizzle typing that obscures the write, keep the write local and
extract only the truly generic non-IO pieces to `packages/core/` (imported from `@remit/core`) or a
pure service.

## Comments

A schema file shows shape and hides reasons. The business reason behind `set null` versus `cascade`,
an insert-only table whose guard is a migration trigger rather than anything visible here, a partial
index that is the structural form of a domain rule, and a column typed to an external library's
contract rather than to Remit's own values are each invisible from the table definition and
expensive to undo. Column-group section comments in large tables are the one sanctioned label-style
comment. See [comments.md](comments.md) ("Where comments belong").
