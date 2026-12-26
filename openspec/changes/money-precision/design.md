# money-precision — design

The change adds seven capabilities: `money`, `amount-input`, `document-pricing`,
`currency-inheritance`, `currency-changes`, `card-payments` and `unbilled-work`. It modifies
`audit-actors`. It has no new screen. The proposal fixes the what; this file fixes the order, the
code paths and the choices made while planning. Paths are under `apps/web/` unless they start at the
root.

## Approach

### One function owns the stored scale

Today every amount is written in hundredths, and this change writes it at the currency's ISO
exponent. The parser, the formatter, the Stripe adapter and the SQL that compares currencies must
all use the same scale in every commit, so they all ask one function: `getAmountDigits(currency)` in
`packages/core/money.ts`.

1. **Before the switch** it returns 2 for every currency. Every call site moves onto currency-aware
   helpers built on it. The Stripe adapter converts from it, so GAP-145 is fixed here: a 500 JPY
   invoice, still stored as `50000`, is charged as `500`.
2. **The switch** is one commit. `getAmountDigits` returns the ISO exponent, and the fixtures and
   seeds that name a stored integer move with it. No call site changes.
3. **After the switch** come the rules, the architecture map and the CHANGELOG.

No row is converted at any step (proposal section 4). A database written before the switch holds the
other scale, so it is recreated and reseeded.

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
  currencies. Each amount they return is a safe integer, or they throw. Only the comparison takes
  totals beyond that range, for a summary that shows them.
- **`format.ts`**: formatters for an amount, a unit price, a quantity, a percentage and hundredths
  of an hour. `Intl` gets its digits from the table and its value as a decimal string, which
  `Intl.NumberFormat` formats without a float.

The `*Cents` names stay. `parseAmountToCents` and `formatCentsForInput` gain a `currency` argument,
which is optional while call sites convert and required well before the switch. `isAmountText`
checks only that a text is an amount, and `getAmountRefusal` says why a currency cannot store it.

### Where a typed amount becomes minor units

A schema cannot know the currency when the payload does not carry it: a project, a task, a time
entry, a payment, a credit note, a late-fee adjustment or the invoicing settings.

- **Schemas check the shape.** An amount stays the string the control holds, as `clients/schemas.ts`
  already does, and must be a plain decimal. How many decimals it may have is checked where the
  currency is known: in the action, or in the refinement of a payload that carries its currency.
- **The action converts.** It reads the currency from the database, never from the browser, and
  calls `convertTypedAmount(value, currency)` (`lib/utils/amounts.ts`). An amount the currency
  cannot store throws an error whose message names its decimals, or says that the amount is too
  large, and the form shows it in the place it already shows an action's error.
- **Payloads that carry their currency** (invoice, proposal, recurring invoice, expense, client)
  also check the digits in the schema (`refineAmounts`), so the browser shows a field error. Their
  actions convert with `requireAmount`, which throws where a null would store no amount.
- **Quantities, unit prices and percentages** need no currency. Their schemas return normalized
  decimal strings, so no float exists between the control and the column.
- **Currency codes.** A schema accepts any code with an exponent. The action refuses one that is not
  selectable, unless the row already holds it.

### Safe integers

`database/schema/helpers.ts` gains `amountColumn(name)`, a Drizzle `customType` whose SQL type is
`bigint` and whose reader passes through `toSafeAmount`. Every `*_cents` column uses it, so a value
outside the safe range fails where it is read instead of losing digits. The SQL type does not
change, so `pnpm database:generate` must report no change. SQL sums do not pass through a column, so
each wraps its result in `readStoredAmount`, the reader of the column. The balance of a client is
the one exception: its invoices can each be valid and pass the range together, and it is only shown.

Two rates are stored before the hours they price are known, so each is checked against a year of
hours, 8,760, and refused when that value would pass the range. `startTimer` checks the rate of the
timer. `refuseUnsafeInvoice` prices a recurring schedule when it is saved, with a year of hours at
its overage rate when it has a retainer.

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
- `payment.stripe.rejected` records Stripe's own integer and currency beside Remit's amount, which
  is null when the amount does not convert.
- The idempotency key keeps its form and uses Remit's amount.

### Numeric columns

Every schema change is a plain `pnpm database:generate`, one file per change, except the unit price.
Drizzle-kit asks an interactive question when one migration both adds and drops a column in a table,
so that commit generates two files: the first adds `unit_price` NOT NULL and moves the check to it,
the second drops `unit_price_cents`.

PostgreSQL refuses a NOT NULL column without a default on a table that holds rows. So a database
that already holds lines, or projects without a currency, cannot take these files. The test database
is recreated before it migrates: `pnpm database:test:down`, `up`, then `migrate`.

`line_items_blueprint` is jsonb. Its Zod schema and its types change, and no migration does.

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
- **Deletes and billing.** Erasure and the retention purge lock clients and then projects before
  their first delete (`lockClientsAndProjects`), and the operator's reset locks the settings before
  both. Billing and the job of a recurring schedule lock the settings, the client and its projects,
  and then the entries, before they price them (`lockForBilling`), and leave a running timer alone.
- **Audit.** Every entry here is written in the transaction of its change. `client.updated` joins
  it, each moved project gets a `project.updated` entry naming its changed fields, and each task
  whose rate is rescaled a `task.updated`. A default change writes a new
  `settings.defaultCurrency.changed`, and a `client.updated` for each client that follows the
  default and whose rate is rescaled. The time and task writes above write their entries in their
  new transaction too, which is what `audit-actors` gains.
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
would otherwise be charged reports one. The sweep logs one line per reason with the invoice ids,
`total_too_large` included, for a fee that would take the total past the safe range. It locks each
invoice before it reads it, so a payment saved during the sweep counts, and one invoice with an
unreadable amount does not stop the others.

### Comparing and adding currencies

- `database/majorUnits.ts` builds the SQL that multiplies an amount by the unit of its currency,
  such as 0.01, with a `CASE` generated from `getAmountDigits`. A product of `numeric` is exact,
  where the quotient of a large amount is rounded. The four range filters, the sorts on totals and
  the sort on expense amounts use it.
- `DataTableRangeFilter` sends what the user typed, in major units, and the list schemas accept a
  decimal. The control looks the same.
- The leading currency of the dashboard and of a report, and the four summaries, use the core
  comparison. The bar widths use `approximateMajorUnits`.
- `getClientOutstandingSubquery` groups by client and invoice currency. The list, its filter and
  sort, the detail page and API v1 take the row in the client's own currency, and the API
  description says so. The summary band totals every row by currency, apart from the client rows it
  counts, so a client that owes in two currencies is still one client. Health, its counts and its
  filter are `owing` when any row is above zero. The billing trend adds only amounts in the client's
  currency and counts every invoice, because a count needs no exchange rate. The other dashboard and
  report sums already stay within one currency.

## Decisions taken while planning

Approved by the owner at Gate 2. None changes an answer given at Gate 1.

- **P1 A rate from another currency keeps its number.** A project can differ in currency from its
  client, so the rate ladder can cross currencies. Keeping the number is today's behaviour. Skipping
  the rung, as a late fee is skipped, would log time at zero for anyone whose default rate and
  client differ in currency.
- **P4 A withdrawn code stays editable** on the row that holds it. Otherwise the phone number of a
  client could not be changed once its currency is withdrawn, as BGN was.
- **P5 Exponents of withdrawn codes** cover only the eight codes `CurrencySelect` offers today,
  because the ISO historical list gives none. A code withdrawn later keeps the exponent it had.
- **P6 Saving a client writes the currency the form shows**, as today, so editing a client that
  followed the default stops it following.
- **P8 A client's balance counts only invoices in the client's currency.** Today it adds every
  currency together under the client's code, which after the switch would show 500.00 EUR as 50,000
  yen. What a client owes in another currency shows in the summary band and on the invoices, not on
  the client's row. Showing several balances per client would need a design.

## Alternatives rejected

- **Move the call sites and the scale in one commit.** Dozens of files cannot be reviewed as one
  step.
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

approved
