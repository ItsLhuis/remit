# money-precision

## Product position

Remit is wrong for every currency whose ISO 4217 minor unit is not 2, and inexact for the rest. R8
2.1 and GAP-8 describe the arithmetic; the survey for this proposal found a worse case in card
payments (GAP-145).

- **Wrong scale.** Parsing, formatting and input helpers use 100 for every currency
  (`packages/core/money.ts`, `packages/core/format.ts`). A 500 JPY invoice is stored as `50000`.
- **Wrong charge.** `apps/web/features/payments/stripeCheckout.ts:138` sends the stored integer to
  Stripe. That invoice is charged as 50,000 JPY, 100 times too much. A 1.25 KWD invoice is stored as
  `125` and sent as 0.125 KWD, a tenth of what is due. The webhook stores what Stripe reports
  without converting it, so both errors settle the invoice and nothing looks wrong.
- **Wrong cent.** Quantities, rates and percentages go through floats. `0.29 × 50` cents rounds to
  14 instead of 15, and 2,934 seconds at 95.00 an hour gives 77.42 instead of 77.43.
  `Math.round(-2.5)` is `-2`, not the half away from zero that EN 16931 states (R8 2.3).
- **No price below a cent.** `line_items.unit_price_cents` cannot hold a metered price such as
  0.0042.

Who gains: anyone who bills in yen, won, dinar or króna gets correct amounts and correct card
charges, and everyone gets totals that match a calculator. It comes now because it changes the
meaning of stored integers. `issuance-series` freezes documents, `ledger-books` posts them and
`migration-squash` fixes the baseline, so each of those makes this change harder.

## Decisions

The owner settled these before this proposal was written. The answers given at Gate 1 are under
"Gate 1 decisions".

1. **FR2 is accepted** with the storage scales of R8 2.4 (section 1 below). Unit-of-measure factors
   and fixed per-unit taxes have no column today, so only their scale is recorded in the rules.
2. **`packages/core` owns the ISO 4217 table and one rounding primitive.** The table holds code,
   numeric code, name and exponent, and keeps historical codes with the month they were withdrawn.
   The primitive takes an explicit mode, half away from zero by default, and is built on BigInt with
   no decimal dependency. `numeric` values cross the query boundary as strings. A result outside the
   safe integer range is refused.
3. **Every parse, format and input helper takes the currency.** `Intl` receives its fraction digits
   from the table. `CurrencySelect` and every currency schema validate against the table.
4. **`line_items.unit_price_cents` becomes `unit_price numeric(28,10)` in major units.** API v1
   returns `unitPrice` and `quantity` as decimal strings.
5. **The migration rescales existing amounts** of currencies whose exponent is not 2. A row without
   its own currency resolves it through its parent, then the instance default. The migration aborts
   and names the rows when a value does not convert exactly. It never recomputes a stored total and
   never touches a sealed audit entry.
6. **Stripe amounts go through one adapter in both directions**, with ISK and UGX sent as
   two-decimal values. Card payment is offered only in currencies whose rule Stripe's documentation
   states (section 5). The defect is GAP-145, owned by this change.
7. **Out of scope** items are listed under Out.
8. **The `*Cents` names stay.** `rename-minor-units` is a new Next entry just before
   `migration-squash`.

## Scope

### In

#### 1. Storage scales

| Value                  | Columns                                                                                                                                                                                       | From             | To                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------- |
| Amounts                | Every `*_cents` column except the unit price                                                                                                                                                  | `bigint`         | Unchanged type; ISO minor units |
| Unit price             | `line_items.unit_price_cents`, renamed `unit_price`                                                                                                                                           | `bigint`         | `numeric(28,10)`, major units   |
| Quantity               | `line_items.quantity`                                                                                                                                                                         | `numeric(10,2)`  | `numeric(20,6)`                 |
| Percentages            | `tax_rates.percentage`, `line_items.tax_percentage_snapshot`, `discount_percentage` on `line_items`, `invoices` and `proposals`, `expenses.markup_percentage`, `settings.late_fee_percentage` | `numeric(5,2)`   | `numeric(9,6)`                  |
| Exchange rate          | `invoices.exchange_rate` (no writer today)                                                                                                                                                    | `numeric(20,10)` | `numeric(28,12)`                |
| Recurring lines        | `recurring_invoices.line_items_blueprint` (jsonb): `unitPriceCents`, `quantity` and the percentages                                                                                           | JSON numbers     | `unitPrice` and decimal strings |
| Unit-of-measure factor | None yet; rule only                                                                                                                                                                           | -                | `numeric(28,12)`                |
| Fixed per-unit tax     | None yet; rule only                                                                                                                                                                           | -                | `numeric(28,10)`, major units   |

`line_items_blueprint` is not in R8. It holds money as JSON numbers and a recurring invoice is
priced from it, so it moves with the columns.

#### 2. `packages/core`

- **The table**, taken from the SIX current list (published 2026-09-17) and historical list
  (published 2026-01-01), with both dates in the file. The historical list gives a withdrawal month
  but no minor units. The table fills them in for the eight withdrawn codes `CurrencySelect` offers
  today (ANG, BGN, EEK, HRK, LTL, LVL, SLL and VEF, all 2). Any other withdrawn code has no
  exponent, like a metal. A lookup of an unknown code, or of one with no exponent, is an error,
  never exponent 2.
- **The primitive.** Multiply and divide exact decimals (BigInt minor units, `numeric` strings,
  integer ratios such as seconds over 3,600) and round once to a currency's exponent.
- **Largest-remainder allocation**, exact. Today's `allocateShares` picks remainders from floats.
- **Helpers** to parse, format and render an input value for an amount, a unit price and a plain
  decimal. No float sits between the input or the database and the rounded result.
- **Input limits.** A form accepts what the column stores and refuses more: ten decimals for a unit
  price, six for a quantity or a percentage, and the currency's exponent for an amount.
- **Display** shows at least the currency's digits for a price, and drops trailing zeros from
  quantities and percentages.
- **The safe-integer check** where a `bigint` or an SQL `sum()` becomes a `number`. Queries call
  `Number(...)` for this today and lose precision silently.

The three totals calculators stay in their features. An invoice, a proposal and a credit note are
distinct documents whose rules may diverge, as their own comments say; only the arithmetic is
shared.

#### 3. Currency choice

A new record accepts a code on the current ISO list that has an exponent and is not a fund code. An
edit also accepts the code the row already holds, so a client billed in a withdrawn currency such as
BGN can still be edited. A row holding a withdrawn code displays and exports with that code's
exponent. `CurrencySelect` takes its list from the table instead of `country-data-list`, which
changes what it offers:

- It stops offering the eight withdrawn codes it lists today, except as the current value of a row
  that holds one.
- It starts offering valid ones it hides, such as `VND`, `XAF`, `XOF`, `XPF`, `OMR` and `VES`.
- Metals, test codes and fund codes stay out.

`CountrySelect` keeps `country-data-list`. The control's look does not change.

#### 4. Migration

- **`unit_price` is `unit_price_cents / 100` for every currency.** The old column always held
  hundredths of a major unit, so this is exact and cannot abort. The blueprint's unit price converts
  the same way.
- **Amounts** in a currency with exponent `e` are multiplied by `10^(e-2)`. Exponents 3 and 4 always
  convert exactly. Exponent 0 aborts when the stored value is not a multiple of 100.
- **Currency resolution** for a row that has none:

  | Rows                                                        | Currency                                      |
  | ----------------------------------------------------------- | --------------------------------------------- |
  | `line_items` amounts                                        | The proposal, invoice or credit note          |
  | `clients.default_hourly_rate_cents`                         | The client, then the instance default         |
  | `projects.budget_cents`, `projects.hourly_rate_cents`       | The project, the client, the instance default |
  | `tasks.hourly_rate_cents`, both `time_entries` rate columns | The project, the client, the instance default |
  | `settings` hourly rate, late-fee amount and late-fee cap    | The instance default                          |

  Billing, tasks and time tracking skip the client step today; reports use it. The migration writes
  the resolved currency into every project that has none and makes `projects.currency` NOT NULL, so
  from then on every reader takes it from the project.

- **Soft-deleted rows convert too**, since they can be restored from the trash.
- **A currency code with no exponent in the table** aborts the migration like an inexact value does,
  whether or not its row holds an amount.
- **All or nothing.** An abort changes nothing and lists table, id, currency and value of every row
  at fault, not only the first.
- **No override.** Nothing rounds a row for the operator. `docs/operations/UPGRADE.md` shows how to
  list the rows and how to correct each by hand, including the rows the application refuses to edit,
  and its correction for a document keeps the lines adding up to the document.
- **The same check runs before anything is replaced.** `scripts/host/upgrade.sh` runs it from the
  new image before it replaces any container, and `remit:restore` runs it over the archive's rows
  before it replaces the database. A failure in either leaves the running version and its data as
  they were.
- **The worker stops first.** `upgrade.sh` stops the old worker before the new version migrates, so
  no process on the old scale writes an amount after the conversion.

The migration is hand-written because Drizzle cannot express the conversion. `migration-squash`
drops it as a data correction.

**Audit entries keep their old scale.** The invoice page reads the fixed late-fee amount back from
the `invoice.late_fee.applied` entry (`apps/web/features/invoices/queries.ts`, `getInvoiceLateFee`),
so after the migration it would misread older entries. The migration therefore appends one audit
entry recording the rescale, and readers treat amounts in entries before it as hundredths. It writes
the entry only when `audit_logs` already holds history. The one `audit.log.reshaped` entry that
`0015_reshape_audit_logs.sql` writes on every database, a new one included, does not count. A test
proves that the entry is sealed and verifies. `audit_logs` itself is not rewritten.

#### 5. Stripe adapter

One module converts between Remit's minor units and Stripe's `amount`, used by `stripeCheckout.ts`
(`unit_amount`) and `stripeWebhook.ts` (`amount_received`). The rules come from the live
[Supported currencies](https://docs.stripe.com/currencies) page, which the owner read in a browser
on 2026-12-23:

| Currencies                                                              | Stripe `amount`                                                                        |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Two decimals in ISO, MGA aside                                          | Minor units, the page's default                                                        |
| BIF, CLP, DJF, GNF, JPY, KMF, KRW, PYG, RWF, VND, VUV, XAF, XOF and XPF | Major units: 500 JPY is `500`                                                          |
| MGA                                                                     | Major units, although ISO gives it two decimals, so only whole ariary can be charged   |
| ISK, UGX                                                                | Two-decimal values ending in `00`: 5 UGX is `500`. UGX is on the zero-decimal list too |
| BHD, JOD, KWD, OMR, TND, and every other currency                       | The page gives no rule: no card payment                                                |

- An amount that does not convert exactly is refused in both directions, never rounded.
- A currency or an amount that cannot be charged is not offered for card payment on the public page.
- HUF and TWD are special only for payouts, which Remit does not make.
- ISK and UGX are charged correctly today, because the old scale happens to match Stripe's.
  Rescaling without the adapter would break them, so the adapter lands first.

**Upgrade consequences**, for the CHANGELOG:

- A card payment already taken in a currency Stripe treats as zero-decimal (UGX aside) collected 100
  times the invoice. The migration converts the row like any other amount, so the invoice stays
  settled. The notes give a query that lists these payments, to be refunded in Stripe, and the
  underpaid three-decimal ones.
- A Checkout Session opened before the upgrade and paid after it still carries the old amount. For
  JPY the webhook refuses it as an overpayment, and for a three-decimal currency as one with no
  rule. Both record `payment.stripe.rejected`.

#### 6. Every place that computes money outside `packages/core`

Paths are under `apps/web/`. The plan covers each one.

**Multiplies, divides or rounds:**

| Area                    | Place                                                                                       | What it does                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Invoice totals          | `features/invoices/services/calculateInvoiceTotal.ts:96,125,141,155-159`                    | Line gross, tax, percentage discount, discount shares                                                |
| Proposal totals         | `features/proposals/services/calculateProposalTotal.ts:93,122,138,152-156`                  | The same                                                                                             |
| Credit note totals      | `features/creditNotes/services/calculateCreditNoteTotal.ts:72,75,82`                        | Line gross, tax, percentage discount                                                                 |
| Credit note average     | `features/creditNotes/services/summarizeCreditNotes.ts:53`                                  | Mean amount                                                                                          |
| Late fees (section 8)   | `features/invoices/services/lateFee.ts:72,141`                                              | Percentage of the outstanding amount                                                                 |
| Expense markup          | `features/expenses/services/expenseRebilling.ts:16`                                         | Amount plus markup                                                                                   |
| Unbilled work           | `features/dashboard/services/summarizeUnbilledWork.ts:44,57`                                | A second copy of time value and of markup                                                            |
| Retainer overage        | `features/recurringInvoices/services/retainerPool.ts:35,56`                                 | Overage value from float hours                                                                       |
| Overage line            | `features/recurringInvoices/jobs.ts`, `toOverageLineItems`                                  | Bills unrounded float hours, so the stored quantity times the price can differ from the stored total |
| Time value              | `features/timeTracking/services/timeEntryDuration.ts:34`                                    | Seconds times the hourly rate; also feeds reports, the API and the unbilled totals                   |
| Rate ladder (section 7) | `features/timeTracking/services/resolveHourlyRate.ts`                                       | Reads the client's and the instance's rate as if they were in the project's currency                 |
| Billed hours            | `features/invoices/services/billableConversion.ts:76`                                       | Seconds to hundredths of an hour                                                                     |
| Billable lines          | `features/invoices/services/billableConversion.ts`, `toTimeLineDraft`, `toExpenseLineDraft` | Hourly rate or marked-up expense becomes a unit price, now in major units                            |
| Billing preview         | `features/invoices/components/BillableWorkSheet/BillableWorkPreview.tsx:57,96`              | Recomputes the line gross in the component                                                           |
| Range filter            | `components/ui/DataTable/DataTableRangeFilter.tsx:22,25`                                    | Divides and multiplies by 100 with no currency                                                       |
| Demo seed               | `scripts/core/seedDemo/plan.ts:528,586,634-635,678,696,723,741,780-781,793`                 | Tax at 0.23, price splits, line totals                                                               |
| Demo seed output        | `scripts/core/seedDemo/runSeedDemo.ts:575`                                                  | Its own `Intl` formatter, dividing by 100                                                            |

**Reads a `numeric` as a float on the way to one of those:**

- Quantities and percentages: `features/{invoices,proposals,creditNotes}/queries.ts`,
  `features/invoices/{conversion,invoiceWrites,billing}.ts`,
  `features/invoices/services/invoiceDiscount.ts`,
  `features/{dashboard,expenses,reports}/queries.ts` and `features/settings/tax-rates/queries.ts`.
- Tax rate maps: the `mutations.ts` of invoices, proposals, credit notes and recurring invoices.
- `features/settings/tax-rates/mutations.ts:296`, which writes a rate through `toFixed(2)`.
- Live form previews: `InvoicePricingSection.tsx`, `ProposalPricingSection.tsx` and
  `CreditNotePricingSection.tsx`, which parse prices, quantities and percentages again in the
  browser.

**Prints money, a quantity or a percentage:**

- **CSV.** `features/expenses/services/buildExpenseCsvRows.ts:76,80` and
  `features/reports/services/buildReportCsvRows.ts:38`. Line 39 of the latter formats _hours_ with
  the money helper, so hours need their own formatter or a yen report would print them 100 times too
  large.
- **Report PDF and screen.** `features/reports/services/formatReportCell.ts`.
- **Document PDF and public pages.** `invoiceRenderData.ts`, `proposalRenderData.ts` and
  `creditNoteRenderData.ts` print `quantity`, tax and discount percentages as the raw column text.
  At the new scales "2.00" would read "2.000000" and "23.00%" would read "23.000000%", so these need
  a formatter.
- **Emails.** `features/invoices/{emailJob,jobs}.ts` and `features/proposals/emailJob.ts`.
- **API v1, OpenAPI and MCP.** `features/api/responseSchemas.ts`,
  `features/api/services/serializers.ts` and the instructions in `features/mcp/buildMcpServer.ts`.
- **Instance export.** `features/dataExport/services/exportSubgraphTables.ts` names the renamed
  column.

**Compares amounts of different currencies.** One scale for every currency hid this. After the
change, 500 JPY and 5.00 EUR are both `500`, so each of these needs major units:

- The sort on expense amounts: `features/expenses/queries.ts:370`.
- The range filters and the sort on totals: `features/invoices/overviewQueries.ts:138-139,269-270`,
  `features/proposals/overviewQueries.ts:114,228-229`, `features/creditNotes/queries.ts:246,379-380`
  and `features/clients/queries.ts:122,335-336`.
- The leading currency: `features/dashboard/services/currencyTotals.ts`, and the summaries of
  invoices, proposals, credit notes and clients.
- The bar widths in `features/clients/components/ClientsListPage/OutstandingBreakdown.tsx:37`.
- A client's balance and billing trend: `features/clients/queryFragments.ts:39` and
  `features/clients/queries.ts:396` add up the client's invoices whatever their currency and label
  the sum with the client's. Each keeps only the invoices in the client's currency. The summary
  band, which already lists one total per currency, takes the rest, and a client that owes in any
  currency still reads as owing.

**Not on the list because they are safe.** Additions and subtractions within one document or
currency stay integer arithmetic and need only the safe-range check. Shares, deltas and win rates on
the dashboard are display ratios, not money.

#### 7. Currency changes

Hourly rates, budgets and the late-fee settings take their currency from another record. A write
that changes that currency keeps the number the user typed: 50.00 EUR an hour becomes 50 JPY, never
5,000. It rescales the stored amounts in the same transaction and is refused, naming the record,
when one does not convert exactly.

- **A project stores its own currency.** It takes the client's when it is created. An ordinary edit
  leaves it alone; `updateProject` copies the client's currency on every save today.
- **Changing a client's currency** moves the client's projects that have no logged time, their
  budgets and rates, and their tasks' rates.
- **A project with any time entry**, billed or not, keeps its currency and cannot move to a client
  with another one. A project without time that moves to such a client takes the new client's.
- **Changing the instance default** rescales the settings amounts and the default rate of the
  clients that follow the default. Projects keep their currency.
- **An inherited rate.** A project can now differ in currency from its client or the instance. Time
  logged on it still takes the number of their rate, as today, and is refused with a message when
  the project's currency cannot hold that number.

#### 8. Late fees

The fixed fee and the cap are in the instance's default currency, and Remit has no rates to convert
them with.

- A fixed fee is charged only on invoices in the default currency.
- A percentage fee with no cap applies in every currency.
- A percentage fee with a cap is charged only in the default currency. In another it is skipped,
  never charged without its cap.
- Each skip has its own named reason, which the nightly sweep logs.

#### 9. Rules and docs

- `.agents/rules/money-and-dates.md`: the primitive and its default mode replace `Math.round`;
  helpers take a currency; `numeric` stays a string.
- `.agents/rules/database.md`: the scale table, including the two values with no column yet, and the
  removal of the advice to call `Intl.NumberFormat` directly.
- `.agents/rules/queries.md` and `.agents/agents/reviewer.md`, where they describe money conversion.
- CHANGELOG: the API change, the migration, how an abort reads, the Stripe consequences above, and
  the new currency-change and late-fee behaviour.

### Out

- Tax rounded per document per rate, and rounding modes chosen by a rule pack: `tax-engine`. Tax
  stays per line here.
- FX rates and snapshots: `fx-rates`. `exchange_rate` only changes scale.
- The currency exponent stored on issued snapshots: `issuance-series`.
- Cash rounding.
- Hourly rates below one minor unit. Hourly rates stay `bigint`.
- Renaming `*Cents` identifiers and `*_cents` columns: `rename-minor-units`.
- Any visual change to a form, table or document.

## Capabilities touched

- `money` (new): currencies, exact arithmetic, rounding, storage, conversion, input and display.
- `currency-inheritance` (new): which currency an amount without its own takes, and what happens
  when that currency changes. Late fees belong here.
- `card-payments` (new): only the amount conversion at the Stripe boundary.

`audit-trail` is at the 300-line limit `tests/docs/openspec.test.ts` enforces, so the rule for
reading older audit amounts goes in `money`.

## Spec impact

- Added, in `money`:
  - Currencies come from the ISO 4217 table, withdrawn codes included.
  - Amounts are stored in the currency's own minor unit.
  - Monetary arithmetic is exact and rounds once, half away from zero.
  - Displayed fraction digits follow the table, not `Intl` defaults.
  - Input that cannot be stored exactly is refused.
  - Amounts outside the safe integer range are refused.
  - Amounts in different currencies are compared in major units and never added together.
  - An instance's amounts are converted whole or not at all, and the check runs before an upgrade or
    a restore replaces anything.
  - Amounts recorded in the audit log before the rescale entry are read at the old scale.
  - API v1 returns unit prices and quantities as decimal strings.
- Added, in `currency-inheritance`:
  - A project keeps its own currency.
  - Changing a currency keeps the number the user typed, or is refused.
  - Logged time fixes its project's currency.
  - An inherited rate keeps its number.
  - A late fee is never charged from an amount in another currency.
- Added, in `card-payments`:
  - A card charge equals the amount the invoice shows, in every supported currency.
  - A currency or amount Stripe cannot represent exactly is not offered for card payment.
- Modified: none.
- Removed: none.
- Unchanged behaviour that must survive:
  - Stored totals of existing documents. In a two-decimal currency no stored amount changes.
  - The order of discounts and tax, per-line tax rounding, and the largest-remainder split with ties
    to the earlier line.
  - A converted proposal has the same totals as its invoice.
  - Lines add up exactly to their document's total.
  - Time bills in hundredths of an hour, although the column can hold more.
  - A late fee is charged at most once, and one that rounds to zero is not charged.
  - The Checkout idempotency key and the `remit_invoice_id` metadata contract.
  - Audit entries, seals and checkpoints verify as before.

### Gate 1 decisions

- **Q1 No override.** An abort lists every row and a person corrects each figure. The same check
  also runs before `upgrade.sh` replaces any container and before a restore replaces the database,
  so a failure leaves the old version running. The documented hand correction keeps the lines adding
  up to their document (section 4).
- **Q2 Card payment only where the rule is confirmed.** The live page settles the zero-decimal list,
  ISK, UGX and MGA. It gives no rule for BHD, JOD, KWD, OMR and TND, so they get no card payment
  (section 5).
- **Q3 Input limits.** Accepted as recommended (section 2).
- **Q4 Currency changes, amended.** Every project stores its own currency, and any logged time fixes
  it (sections 4 and 7).
- **Q5 Late fees, amended.** A fixed fee, or a percentage fee with a cap, applies only in the
  default currency. A capped fee is skipped with a named reason, never charged uncapped (section 8).
- **Rescale entry.** The migration writes it only when `audit_logs` already holds rows, and a test
  proves that it seals and verifies (section 4).
- **One scale per commit.** No commit may leave the stored scale, the helpers and the Stripe
  conversion disagreeing. `design.md` orders the tasks around that switch.

## Open questions

None.

## Gate 1

approved
