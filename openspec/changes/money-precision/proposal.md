# money-precision

## Product position

"Today", here and in `design.md`, is the code before this change.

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
`migration-squash` fixes the baseline, so each of those makes this change harder. Remit has no
installation yet, so no stored amount has to be converted.

## Decisions

The owner settled these. The answers given at Gate 1 and the correction given at Gate 2 are under
"Gate decisions".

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
5. **Nothing stored is converted.** Remit was never released (`AGENTS.md`, owner decision 2), so
   every schema change is a plain generated migration, and development databases are recreated and
   reseeded.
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
| Unit price             | `line_items.unit_price_cents`, replaced by `unit_price`                                                                                                                                       | `bigint`         | `numeric(28,10)`, major units   |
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
- **The safe-integer check** where a `bigint` column, or an SQL `sum()` that decides or stores
  something, becomes a `number`. Queries call `Number(...)` for this today and lose precision
  silently. A total that is only shown stays the nearest number, because valid amounts can pass the
  range together. The rate of a timer that starts, and the overage rate of a retainer that is saved,
  have no hours yet, so each is checked against a year of them.

The three totals calculators stay in their features. An invoice, a proposal and a credit note are
distinct documents whose rules may diverge, as their own comments say; only the arithmetic is
shared.

#### 3. Currency choice

A new record accepts a code on the current ISO list that has an exponent and is not a fund code. An
edit also accepts the code the row already holds, so a client whose currency is later withdrawn, as
BGN was, can still be edited. A row holding a withdrawn code displays and exports with that code's
exponent. `CurrencySelect` takes its list from the table instead of `country-data-list`, which
changes what it offers:

- It stops offering the eight withdrawn codes it lists today, except as the current value of a row
  that holds one.
- It starts offering valid ones it hides, such as `VND`, `XAF`, `XOF`, `XPF`, `OMR` and `VES`.
- Metals, test codes and fund codes stay out.

`CountrySelect` keeps `country-data-list`. The control's look does not change.

#### 4. Schema, and the currency of each amount

- **Plain generated migrations.** They widen the scales of section 1, replace `unit_price_cents`
  with `unit_price`, and make `projects.currency` NOT NULL. None fills or converts a row, so they
  need an empty database. A development database from before this change, and any backup archive of
  one, is discarded: it is recreated and reseeded.
- **`line_items_blueprint`** is jsonb, so its new shape needs no migration.
- **Every amount is read in one currency:**

  | Amounts                                                  | Currency                              |
  | -------------------------------------------------------- | ------------------------------------- |
  | Documents, payments, expenses                            | Their own, or their document's        |
  | `line_items` amounts                                     | The proposal, invoice or credit note  |
  | `clients.default_hourly_rate_cents`                      | The client, then the instance default |
  | `projects.budget_cents`, `projects.hourly_rate_cents`    | The project                           |
  | `tasks.hourly_rate_cents`, both `time_entries` rates     | The project                           |
  | `settings` hourly rate, late-fee amount and late-fee cap | The instance default                  |

  Today billing, tasks and time tracking fall back from the project to the instance default, and
  reports go through the client. With the column NOT NULL, every reader takes it from the project.

#### 5. Stripe adapter

One module converts between Remit's minor units and Stripe's `amount`, used by `stripeCheckout.ts`
(`unit_amount`) and `stripeWebhook.ts` (`amount_received`). The rules come from the live
[Supported currencies](https://docs.stripe.com/currencies) page, which the owner read in a browser
on 2026-12-23:

| Currencies                                                              | Stripe `amount`                                                                        |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Two decimals in ISO, except MGA, withdrawn codes and fund codes         | Minor units, the page's default                                                        |
| BIF, CLP, DJF, GNF, JPY, KMF, KRW, PYG, RWF, VND, VUV, XAF, XOF and XPF | Major units: 500 JPY is `500`                                                          |
| MGA                                                                     | Major units, although ISO gives it two decimals, so only whole ariary can be charged   |
| ISK, UGX                                                                | Two-decimal values ending in `00`: 5 UGX is `500`. UGX is on the zero-decimal list too |
| BHD, JOD, KWD, OMR, TND, and every other currency                       | The page gives no rule: no card payment                                                |

- An amount that does not convert exactly is refused in both directions, never rounded.
- A currency or an amount that cannot be charged is not offered for card payment on the public page.
- HUF and TWD are special only for payouts, which Remit does not make.
- ISK and UGX are charged correctly today, because the old scale happens to match Stripe's. The new
  scale without the adapter would break them, so the adapter lands first.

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
  the sum with the client's. Each adds only the amounts in the client's currency. The number of
  invoices beside the trend counts every one, because a count needs no exchange rate. The summary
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
- **Writes that overlap.** Every write that changes one of these currencies, or stores an amount
  that depends on one, locks what it reads, in one order. Erasure, the retention purge, billing and
  the job of a recurring schedule take the same locks, so invoiced time cannot change under its
  invoice. Starting a timer, creating, editing or deleting a time entry, creating or editing a task
  or a project, editing a client and saving the invoicing settings write their audit entry in the
  transaction that takes these locks, so each fails when its entry cannot be written.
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
- `.agents/rules/queries.md`, `forms.md` and `architecture.md`, and `.agents/agents/reviewer.md`,
  where they describe money conversion or list its helpers.
- `docs/architecture/ARCHITECTURE.md`, where it states how money is stored.
- CHANGELOG: correct amounts and card charges in every currency, the API change, and the new
  currency-change, client-balance and late-fee behaviour. No upgrade note (owner decision 2).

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

- `money` (new): currencies, exact arithmetic, rounding, storage and display.
- `amount-input` (new): what a form accepts and shows for amounts, prices, quantities and
  percentages, and which currency an amount is read in. Split from `money`, which would pass the
  300-line limit.
- `document-pricing` (new): how an invoice, a proposal or a credit note is priced from its lines,
  and what a line shows. Split from `money`, which would pass the 300-line limit.
- `currency-inheritance` (new): which currency an amount without its own takes. Inherited rates and
  late fees belong here.
- `currency-changes` (new): what happens when a client, a project or the instance changes currency,
  and what logged time fixes. Split from `currency-inheritance`, which would pass the 300-line
  limit.
- `card-payments` (new): only the amount conversion at the Stripe boundary.
- `unbilled-work` (new): how recorded time and rebillable expenses are valued and billed.
- `audit-actors` (modified): which writes are not stored when their audit entry cannot be written.

## Spec impact

- Added, in `money`:
  - Currencies come from the ISO 4217 table, withdrawn codes included.
  - Amounts are stored in the currency's own minor unit.
  - Monetary arithmetic is exact and rounds once, half away from zero.
  - Displayed fraction digits follow the table, not `Intl` defaults.
  - Amounts outside the safe integer range are refused.
  - Amounts in different currencies are compared in major units and never added together.
- Added, in `amount-input`:
  - Input that cannot be stored exactly is refused.
  - An amount is read in the currency of its record.
  - A form checks what is on screen.
  - A form shows a stored value as text it accepts back.
- Added, in `document-pricing`:
  - A document is priced exactly and its lines add up to its total.
  - A line shows the numbers it was priced from.
  - API v1 returns unit prices and quantities as decimal strings.
- Added, in `currency-inheritance`:
  - A project keeps its own currency.
  - An inherited rate keeps its number.
  - A client with no currency is in the default currency.
  - The balance of a client is in the currency of the client.
  - A late fee is never charged from an amount in another currency.
- Added, in `currency-changes`:
  - Changing a currency keeps the number the user typed.
  - A currency changes with all of its amounts or not at all.
  - Logged time fixes its project's currency.
- Added, in `card-payments`:
  - A card charge equals the amount the invoice shows, in every supported currency.
  - A currency or amount Stripe cannot represent exactly is not offered for card payment.
- Added, in `unbilled-work`:
  - Work has one value, wherever it is shown.
  - Work too large to value is refused when it is saved.
  - A billed line multiplies to its total.
  - Invoiced time does not change.
- Modified, in `audit-actors`:
  - A signed-in action names the user and the session it ran under. Its scenario for the entry of a
    transactional write covers a started timer, a created or edited task, and a created, edited or
    deleted time entry.
- Removed: none.
- Unchanged behaviour that must survive:
  - An amount typed in a two-decimal currency is stored as the same integer as today.
  - The order of discounts and tax, per-line tax rounding, and the largest-remainder split with ties
    to the earlier line.
  - A converted proposal has the same totals as its invoice.
  - Lines add up exactly to their document's total.
  - Time bills in hundredths of an hour, although the column can hold more.
  - A late fee is charged at most once, and one that rounds to zero is not charged.
  - The Checkout idempotency key and the `remit_invoice_id` metadata contract.
  - Audit entries, seals and checkpoints verify as before.

### Gate decisions

Gate 1:

- **Card payment only where the rule is confirmed.** The live page settles the zero-decimal list,
  ISK, UGX and MGA. It gives no rule for BHD, JOD, KWD, OMR and TND, so they get no card payment
  (section 5).
- **Input limits.** A form accepts what the column stores and refuses more (section 2).
- **Currency changes.** Every project stores its own currency, and any logged time fixes it
  (sections 4 and 7).
- **Late fees.** A fixed fee, or a percentage fee with a cap, applies only in the default currency.
  A capped fee is skipped with a named reason, never charged uncapped (section 8).
- **One scale per commit.** No commit may leave the stored scale, the helpers and the Stripe
  conversion disagreeing. `design.md` orders the tasks around that switch.

Gate 2:

- **No existing data.** The change carries no conversion, no compatibility with earlier rows or
  archives, no upgrade step and no upgrade note (section 4). It overrides any earlier answer that
  assumed stored amounts to protect.

## Open questions

None.

## Gate 1

approved
