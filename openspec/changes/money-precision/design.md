# money-precision — design

The change adds three capabilities: `money`, `currency-inheritance` and `card-payments`. It has no
new screen. The proposal fixes the what; this file fixes the order, the code paths and the choices
made while planning. Paths are under `apps/web/` unless they start at the root.

## Approach

### One function owns the stored scale

Today every amount is stored in hundredths. After this change it is stored at the currency's ISO
exponent. The parser, the formatter, the Stripe adapter and the SQL that compares currencies must
all use the same scale in every commit, so they all ask one function: `getAmountDigits(currency)` in
`packages/core/money.ts`.

1. **Before the switch** it returns 2 for every currency, which is what the database holds. Every
   call site moves onto currency-aware helpers built on it. The Stripe adapter converts from it, so
   GAP-145 is fixed here: a 500 JPY invoice, still stored as `50000`, is charged as `500`.
2. **The switch** is one commit. It adds the migration that rescales the rows, makes
   `getAmountDigits` return the ISO exponent, and teaches the one reader of audit amounts about
   older entries. No call site changes.
3. **After the switch** come the early runs of the check, the runbooks and the rules.

A scale agreement test holds on both sides of the switch, because it never names a stored integer.
For EUR, JPY, KWD, UGX and MGA it parses a typed amount, then requires the formatter, the input
renderer, the major-unit SQL and, where a card can be charged, Stripe's `amount` to give that amount
back. It arrives with the adapter, and each later task that adds a consumer extends it.

### Core modules

All in `packages/core`, pure, with no new dependency:

- **`currencies.ts`**: the ISO table, `getCurrency(code)`, `getCurrencyDigits(code)`, which throws
  for an unknown code or one with no exponent, and `isSelectableCurrency(code)` for the current list
  without funds, metals and test codes. The header names both SIX lists with their dates, and says
  why eight withdrawn codes carry an exponent the historical list does not give.
- **`decimal.ts`**: decimal strings as BigInt plus scale. `parseDecimal(value, { scale })`,
  `multiplyDecimals` and `roundQuotient(numerator, denominator, mode)`. The modes are
  `halfAwayFromZero` (the default) and `halfEven`, so the parameter is real and tested from the
  start.
- **`money.ts`**: `getAmountDigits`, `toSafeAmount` and the operations features need: price a line,
  take a percentage, prorate by an integer ratio, allocate by largest remainder, turn an amount into
  a major-unit decimal, rescale between two currencies (null when inexact) and compare across
  currencies. Each returns a safe integer or throws.
- **`format.ts`**: formatters for an amount, a unit price, a quantity, a percentage and hundredths
  of an hour. `Intl` gets its digits from the table and its value as a decimal string, which
  `Intl.NumberFormat` formats without a float.

The `*Cents` names stay. `parseAmountToCents`, `isValidAmount` and `formatCentsForInput` gain a
`currency` argument. It is optional while call sites convert and required well before the switch.

### Where a typed amount becomes minor units

A schema cannot know the currency when the payload does not carry it: a project, a task, a time
entry, a payment, a credit note, a late-fee adjustment or the invoicing settings.

- **Schemas check the shape.** An amount stays the string the control holds, as `clients/schemas.ts`
  already does, and must be a plain decimal of at most four decimals, the largest exponent in the
  table.
- **The action converts.** It reads the currency from the database, never from the browser, and
  calls `parseAmountToCents(value, currency)`. A null returns a message naming the currency's
  decimals, which the form shows in the place it already shows an action's error.
- **Payloads that carry their currency** (invoice, proposal, recurring invoice, expense, client)
  also check the digits in the schema, so the browser shows a field error.
- **Quantities, unit prices and percentages** need no currency. Their schemas return normalized
  decimal strings, so no float exists between the control and the column.
- **Currency codes.** A schema accepts any code with an exponent. The action refuses one that is not
  selectable, unless the row already holds it.

### Safe integers

`database/schema/helpers.ts` gains `amountColumn(name)`, a Drizzle `customType` whose SQL type is
`bigint` and whose reader passes through `toSafeAmount`. Every `*_cents` column uses it, so a value
outside the safe range fails where it is read instead of losing digits. The SQL type does not
change, so `pnpm database:generate` must report no change. SQL sums do not pass through a column, so
each wraps its result in `toSafeAmount`.

### Arithmetic

- The three totals calculators keep their steps and their comments, and swap `Math.round` on floats
  for the core operations. Inputs become `quantity`, `unitPrice` and percentages as decimal strings,
  plus the document's currency.
- While the column still holds hundredths, callers pass the unit price through the amount-to-decimal
  helper, so this step does not need the new column.
- `summarizeUnbilledWork.ts` stops repeating time value and markup, and imports both through the
  services doors of time tracking and expenses.
- Retainer overage is counted in seconds and rounded once to hundredths of an hour. That figure is
  both the stored quantity and the priced one. Overage that rounds to zero adds no line, where today
  it breaks `chk_line_items_quantity`.
- `BillableWorkPreview.tsx` calls the line-pricing operation the server uses.

### Stripe

`features/payments/services/stripeAmount.ts` is pure and holds the rules of proposal section 5.
Three functions: whether a currency has a rule, Remit to Stripe, and Stripe to Remit. The last two
return null instead of rounding.

- `decideInvoiceCheckout` gains two refusals, `currency_not_chargeable` and
  `amount_not_representable`. The public page's `stripeConfigured` becomes false for such an
  invoice, so the page falls back to states it already has: bank details, or no payment method.
- A two-decimal currency that Stripe does not support still fails when the session is created, as
  today. Nothing is charged.
- The webhook looks for a duplicate intent before it converts, so a replay of a payment recorded
  before the upgrade is still a duplicate and not a rejection.
- `payment.stripe.rejected` records Stripe's own integer and currency beside Remit's amount, which
  is null when the amount does not convert.
- The idempotency key keeps its form and uses Remit's amount.

### Numeric columns

Drizzle-kit asks an interactive question when one migration both adds and drops a column in a table,
and `--custom` migrations leave its snapshot unchanged. So each step is its own file, and Drizzle
runs all pending files in one transaction.

1. Generated: the wider scales of `quantity`, the percentages and `exchange_rate`.
2. Generated: `line_items.unit_price`, nullable. Custom: fill it with `unit_price_cents / 100`.
   Generated: drop `unit_price_cents`, make `unit_price` NOT NULL and move its check.
3. Custom: convert `line_items_blueprint` to `unitPrice` and decimal strings.
4. Custom: write the resolved currency into projects that have none. Generated: make
   `projects.currency` NOT NULL.
5. Custom, at the switch: the check, then the rescale.

Hand-written SQL for steps 2 to 4, for the `line_items` part of step 1 and for the `invoices` part
of the rescale ran in one transaction on a throwaway PostgreSQL 18 holding rows, and committed. The
files Drizzle generates have not been run.

`numeric(9,6)` holds at most 999.999999. A markup of exactly 1000 passes the form today and then
fails in the database, so the form's limit moves below 1000.

### Currency inheritance

- **Locks.** Every write that changes a currency locks in one order: settings, client, projects,
  tasks. It locks a project first and only then looks for time entries. `saveInvoicingSettings`
  locks the settings row before it parses.
- **Time and task writes** hold the settings, client and project rows `FOR SHARE`, in that order, in
  the transaction that inserts, and read the currencies and rates after that. Otherwise a rate read
  in euros could be stored on a project that became yen a moment later.
- **`updateProject`** keeps the stored currency. When the client changes and its currency differs,
  any time entry, one in the trash included, refuses the move. Without time, the project takes the
  new currency: budget and rate are parsed from the form in it, and the task rates are rescaled.
- **`updateClient`** compares the client's effective currency before and after. The client's own
  rate comes from the form, so it needs no rescale. Each project with no time entry is rescaled from
  its own currency, not the client's old one, since the two can differ. Projects and tasks in the
  trash move too, because they can be restored.
- **`saveRegionalDefaultsSettings` and `setup/saveBusinessProfile`** share one write that rescales
  the three settings amounts and the default rate of clients with no currency of their own.
- **Audit.** `client.updated` joins the transaction, each moved project gets a `project.updated`
  entry naming its changed fields, and a default change writes a new
  `settings.defaultCurrency.changed`.
- **Clients with no currency.** `clients/queries.ts` reads them as `"EUR"` in three places whatever
  the default is. They must read the instance default.
- **The rate ladder.** `resolveHourlyRate` receives the currency of the client and settings rungs,
  and rescales the winning rate to the project's currency. A number the project's currency cannot
  hold refuses the write and asks for a rate on the project. Between two-decimal currencies nothing
  changes.
- **Before the switch** every currency has two digits, so every rescale is exact and returns the
  same integer. These writes land first, so the switch never meets a write that ignores the
  currency.

### Late fees

`assessLateFee` takes the invoice's currency and the policy's. It gains the reasons
`fixed_fee_other_currency` and `capped_fee_other_currency`, checked last, so only an invoice that
would otherwise be charged reports one. The sweep logs one line per reason with the invoice ids.

### Comparing and adding currencies

- `database/majorUnits.ts` builds the SQL that divides an amount by its currency's power of ten,
  with a `CASE` generated from `getAmountDigits`. The four range filters, the sorts on totals and
  the sort on expense amounts use it.
- `DataTableRangeFilter` sends what the user typed, in major units, and the list schemas accept a
  decimal. The control looks the same.
- The dashboard's leading currency, the four summaries and the bar widths use the core comparison.
- `getClientOutstandingSubquery` groups by client and invoice currency. The list, its filter and
  sort, the detail page and API v1 take the row in the client's own currency, and the API
  description says so. The summary band totals every row by currency, apart from the client rows it
  counts, so a client that owes in two currencies is still one client. Health, its counts and its
  filter are `owing` when any row is above zero. The billing trend reads only invoices in the
  client's currency. The other dashboard and report sums already stay within one currency.

### The check and the rescale

Two hand-written migrations, in this order:

1. **`check_amount_scale`** changes nothing. It holds a temporary table of codes and exponents, and
   one `DO` block that lists every amount that does not convert, the fixed discounts inside
   `line_items_blueprint` included, and every stored currency code with no exponent. If there are
   any, it raises an error with its own SQLSTATE and every row in the detail: table, id, column (or
   blueprint line), value and currency.
2. **`rescale_amounts`** locks the money tables against writers, multiplies each amount through a
   temporary function that raises when a result is not whole, converts the blueprint's fixed
   discounts, and writes the audit entry. The function matters because PostgreSQL's cast from
   `numeric` to `bigint` rounds silently: `105.5` becomes `106`.

The check reads table and column names from the catalog and skips what is missing, so the same file
runs on an older schema. It finds amounts by the `_cents` suffix, except `unit_price_cents`. A test
compares its tables with the migration's own snapshot, and its exponents with the core table.

The one file runs in three places:

| Where                     | How                                                                                                                                                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container start           | As a pending migration. A failure rolls back every pending migration                                                                                                                                                    |
| `scripts/host/upgrade.sh` | A bundle of its own, `scripts/dist/check-amounts.js`, in a one-off container of the new `app` image, against the live database, in a transaction it always rolls back. It takes no lock that blocks the running version |
| `remit:restore`           | Over the archive's rows, before the backup lock, the snapshot and the first write, and in a dry run                                                                                                                     |

**It must never run on converted amounts**, where 505 JPY is valid and would be refused. The bundle
runs it only while the database has not applied `check_amount_scale`, and a restore only when the
archive's `schemaMigrationId` comes before it in the journal.

**The bundle is not a flag on `migrate.js`.** An image older than the check ignores its arguments,
so `migrate.js --check` would migrate the live database. The one-off container runs
`docker compose run --rm --no-deps -T --entrypoint sh app` with a command that exits 0 when the
image has no `check-amounts.js`: such an image has no conversion to check. The entrypoint is always
overridden, because `docker-entrypoint.sh` migrates whatever its arguments are.

For a restore, `pg_restore --data-only --table=…` writes the money tables of the staged dump as
`COPY` blocks. They load into temporary tables of the same names with text columns, `search_path` is
set to `pg_temp` alone so a table missing from an old archive cannot resolve to the live one, and
the check file runs unchanged. A prototype of the check, without the blueprint, ran both ways on a
throwaway database and listed the same rows. A dry run stages no file today; it will stage the dump
alone, delete it, and need the database for its temporary tables. Its closing message says so.

### Upgrade sequence

`upgrade.sh` becomes: backup, pull, audit signing key, **check**, **stop the worker**, `up -d`,
health.

- The check comes after the key step because a one-off `app` container mounts the audit directory,
  and Docker would create a missing one owned by root.
- A failed check prints the rows, says that no container was replaced, and exits. It warns against
  `docker compose up -d` until the rows are corrected, since the new image is already pulled.
- Compose starts the new `app`, which migrates, while the old worker still runs. That worker would
  read and write the old scale after the conversion, so it stops first.
- The backup and a restore run inside the worker, so a failure after the stop leaves an instance
  that cannot simply be upgraded again. From then on every failure message says how to start the
  worker, and `UPGRADE.md` corrects its statement that a second run is always safe.
- An image with no bundle prints that the check was skipped.
- On a panel host nothing runs `upgrade.sh`. The guide there gives the two commands to run before
  redeploying. Without them the migration still refuses on its own.

### Hand correction

`UPGRADE.md` covers every kind of row the check can list, on the old version. An amount the
application still lets the operator edit is corrected there: rates, budgets, active schedules,
unbilled time and expenses, and payments recorded by hand. The application refuses the rest, so the
runbook gives two SQL blocks. In each the operator names the record, sees it before and after, and
commits or rolls back. They write no audit entry, and the runbook says to keep their output.

**A document**, with its lines and, on an invoice, its payments. An invoice's credit notes are
corrected before the invoice, because they count toward settling it:

- It rounds each line's net, taxable amount and tax to whole units, half away from zero, and the
  fixed discounts stored on the lines and on the document.
- It derives the document from the corrected lines: tax and total are their sums, plus the rounded
  late fee on an invoice, and the subtotal is the taxable sum plus the rounded discount. The lines
  therefore add up by construction.
- It rounds the invoice's payments, card payments and trashed ones included, and changes
  `total_cents` and `amount_paid_cents` in one UPDATE, or `chk_invoices_amount_paid` would refuse
  the step between. When a paid invoice is no longer covered, when the payments exceed the total, or
  when a payment would round to zero, it stops and prints the difference, and the operator names the
  payment that takes it.
- It ends by settling the invoice, or a credit note's parent invoice, when it is sent and now
  covered, with the predicate of `0011_settle_credited_invoices.sql`. Otherwise the invoice would
  stay open with nothing owed.

**One value**, for billed time, billed expenses, rows in the trash, an unknown currency code and the
fixed discount on a line of a schedule that is completed, cancelled or trashed. It changes one named
column of one row, or that discount inside one line of `line_items_blueprint`. An invoice line keeps
its own price, so no total moves.

An integration test extracts both blocks from `UPGRADE.md` and runs them on every kind of row the
application refuses. It then requires the identities, the check and the migration to pass.

### The audit entry

`rescale_amounts` inserts one `instance.amounts.rescaled` row as the `system` actor
`migration:<tag>`, with the number of rows converted per table.

- **Condition.** It inserts only when `audit_logs` holds a row other than `audit.log.reshaped`.
  Migration 0015 writes that row on every database, a new one included, so "holds rows" alone would
  always be true.
- **Reader.** `getInvoiceLateFee` treats an entry whose `seq` is below the rescale entry's as
  hundredths. The fixed amount becomes a major-unit decimal, so an old value with no exact form in
  the currency still shows what was recorded. With no rescale entry, every entry is at the new
  scale.
- **Proof.** One test runs the migration's own `INSERT` after a history entry, seals it and verifies
  the chain. The restore test does the same end to end for an older archive.

## Decisions taken while planning

For the owner's review. None changes an answer given at Gate 1.

- **P1 A rate from another currency keeps its number.** Q4 lets a project differ in currency from
  its client, so the rate ladder can cross currencies. Keeping the number is today's behaviour.
  Skipping the rung, as Q5 does for fees, would log time at zero for anyone whose default rate and
  client differ in currency.
- **P2 The rescale entry ignores 0015's own row** when it decides whether there is history.
- **P3 `upgrade.sh` stops the old worker** before the new version migrates.
- **P4 A withdrawn code stays editable** on the row that holds it. Otherwise a client billed in BGN
  could not have its phone number changed.
- **P5 Exponents of withdrawn codes** cover only the eight codes Remit has offered, because the ISO
  historical list gives none.
- **P6 Saving a client writes the currency the form shows**, as today, so editing a client that
  followed the default stops it following.
- **P7 The rule for older audit amounts lives in `money`**, because `audit-trail` is at its size
  limit.
- **P8 A client's balance counts only invoices in the client's currency.** Today it adds every
  currency together under the client's code, which after the switch would show 500.00 EUR as 50,000
  yen. What a client owes in another currency shows in the summary band and on the invoices, not on
  the client's row. Showing several balances per client would need a design.

## Alternatives rejected

- **Convert the call sites and the data in one commit.** Dozens of files and a migration cannot be
  reviewed as one step.
- **A scale column or a per-row marker while both scales exist.** Every reader and every SQL sum
  would need it, and it would outlive its use.
- **Dry-run all pending migrations as the early check.** It would hold exclusive locks on live
  tables while the old version serves.
- **Restore the archive into a scratch database to check it.** It needs a role that may create
  databases, which a managed PostgreSQL may not give, and twice the space.
- **Pipe the dump through `psql` with the check appended, in one transaction.** `psql` runs
  meta-commands found in its input, and an archive is not a trusted script.
- **A `currencies` table in the database.** It would be a second copy of the core table to keep in
  step, for one `CASE`.
- **Take the digits from `Intl` or CLDR.** They give 0 for HUF, IDR, COP and others where ISO
  gives 2.
- **Parse amounts in the schema with a currency field sent by the form.** The server would trust the
  browser for the scale of a stored amount.

## UI

No mockup is needed. No control, table, page or document layout changes. What a user can notice:

- New messages where a form already shows an action's error: too many decimals for the currency; a
  currency change that does not convert, naming the record; a project whose logged time fixes its
  currency; an inherited rate the project's currency cannot hold.
- `CurrencySelect` lists different currencies, with ISO names.
- Quantities and percentages lose trailing zeros on documents, and prices can show more decimals.
- An invoice that cannot be paid by card shows the page's existing states.
- A client billed in several currencies shows a smaller balance, in one currency (P8).

## Gate 2

pending
