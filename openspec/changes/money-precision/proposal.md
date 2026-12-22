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

The owner settled these before this proposal was written.

1. **FR2 is accepted** with the storage scales of R8 2.4 (section 1 below). Unit-of-measure factors
   and fixed per-unit taxes have no column today, so only their scale is recorded in the rules.
2. **`packages/core` owns the ISO 4217 table and one rounding primitive.** The table holds code,
   numeric code, exponent and validity dates, and keeps historical codes. The primitive takes an
   explicit mode, half away from zero by default, and is built on BigInt with no decimal dependency.
   `numeric` values cross the query boundary as strings. A result outside the safe integer range is
   refused.
3. **Every parse, format and input helper takes the currency.** `Intl` receives its fraction digits
   from the table. `CurrencySelect` and every currency schema validate against the table.
4. **`line_items.unit_price_cents` becomes `unit_price numeric(28,10)` in major units.** API v1
   returns `unitPrice` and `quantity` as decimal strings.
5. **The migration rescales existing amounts** of currencies whose exponent is not 2. A row without
   its own currency resolves it through its parent, then the instance default. The migration aborts
   and names the rows when a value does not convert exactly. It never recomputes a stored total and
   never touches a sealed audit entry.
6. **Stripe amounts go through one adapter in both directions**, with ISK and UGX sent as
   two-decimal values. The three-decimal rule was to be confirmed in the current Stripe
   documentation; it could not be (section 5, Q2). The defect is GAP-145, owned by this change.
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

- **The table**, generated from the SIX current and historical lists, with its source and
  publication date in the file. A lookup of an unknown code is an error, never exponent 2.
- **The primitive.** Multiply and divide exact decimals (BigInt minor units, `numeric` strings,
  integer ratios such as seconds over 3,600) and round once to a currency's exponent.
- **Largest-remainder allocation**, exact. Today's `allocateShares` picks remainders from floats.
- **Helpers** to parse, format and render an input value for an amount, a unit price and a plain
  decimal. No float sits between the input or the database and the rounded result.
- **The safe-integer check** where a `bigint` or an SQL `sum()` becomes a `number`. Queries call
  `Number(...)` for this today and lose precision silently.

The three totals calculators stay in their features. An invoice, a proposal and a credit note are
distinct documents whose rules may diverge, as their own comments say; only the arithmetic is
shared.

#### 3. Currency choice

New writes accept a code the table says is valid today and that has an exponent. A row holding a
withdrawn code still displays and exports with that code's exponent. `CurrencySelect` takes its list
from the table instead of `country-data-list`, which changes what it offers:

- It stops offering withdrawn codes it lists today, such as `EEK`, `LTL`, `LVL`, `VEF` and `SLL`.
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

  Billing, tasks and time tracking skip the client step today; reports use it. The plan makes
  readers follow the same order as the migration.

- **Soft-deleted rows convert too**, since they can be restored from the trash.
- **A code missing from the table** aborts the migration like an inexact value does.
- **All or nothing.** An abort changes nothing and lists table, id, currency and value of every row
  at fault, not only the first.
- **Older archives.** `remit:restore` of an archive taken before this change runs the same
  migration, after it has replaced the database. An abort there leaves the restored data in place at
  the old schema, so the plan checks the archive's rows first or documents the way back to the
  pre-restore snapshot.

The migration is hand-written because Drizzle cannot express the conversion. `migration-squash`
drops it as a data correction.

**Audit entries keep their old scale.** The invoice page reads the fixed late-fee amount back from
the `invoice.late_fee.applied` entry (`apps/web/features/invoices/queries.ts`, `getInvoiceLateFee`),
so after the migration it would misread older entries. The migration therefore appends one audit
entry recording the rescale, and readers treat amounts in entries before it as hundredths.
`audit_logs` itself is not rewritten.

#### 5. Stripe adapter

One module converts between Remit's minor units and Stripe's `amount`, used by `stripeCheckout.ts`
(`unit_amount`) and `stripeWebhook.ts` (`amount_received`). What the current documentation says:

| Currencies                  | Stripe `amount`                                                       | Source                                                                                                                                                 |
| --------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Two decimals (the default)  | Minor units                                                           | [Supported currencies](https://docs.stripe.com/currencies)                                                                                             |
| JPY and "zero-decimal" ones | Major units: 500 JPY is `500`                                         | Same page. The rule is confirmed; the list of codes did not appear in any copy that could be read                                                      |
| ISK, UGX                    | Two-decimal values ending in `00`: 5 ISK is `500`                     | Same page, "Special cases"                                                                                                                             |
| BHD, JOD, KWD, OMR, TND     | **Not confirmed.** Stripe names them as supported three-decimal codes | [UAE support page](https://support.stripe.com/questions/which-payments-methods-and-products-are-available-in-the-uae); the currencies page has no rule |

- The adapter lists each currency and its rule. A currency it does not list has no card payment, and
  an amount that does not convert exactly is refused in both directions, never rounded.
- HUF and TWD are special only for payouts, which Remit does not make.
- ISK and UGX are charged correctly today, because the old scale happens to match Stripe's.
  Rescaling without the adapter would break them, so the two land in the same release.

**Upgrade consequences**, for the CHANGELOG:

- A card payment already taken in a zero-decimal currency (ISK and UGX aside) collected 100 times
  the invoice. The migration converts the row like any other amount, so the invoice stays settled.
  The notes give a query that lists these payments, to be refunded in Stripe, and the underpaid
  three-decimal ones.
- A Checkout Session opened before the upgrade and paid after it still carries the old amount. For
  JPY the webhook refuses it as an overpayment and records `payment.stripe.rejected`.

#### 6. Every place that computes money outside `packages/core`

Paths are under `apps/web/`. The plan covers each one.

**Multiplies, divides or rounds:**

| Area                | Place                                                                                       | What it does                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Invoice totals      | `features/invoices/services/calculateInvoiceTotal.ts:96,125,141,155-159`                    | Line gross, tax, percentage discount, discount shares                                                |
| Proposal totals     | `features/proposals/services/calculateProposalTotal.ts:93,122,138,152-156`                  | The same                                                                                             |
| Credit note totals  | `features/creditNotes/services/calculateCreditNoteTotal.ts:72,75,82`                        | Line gross, tax, percentage discount                                                                 |
| Credit note average | `features/creditNotes/services/summarizeCreditNotes.ts:53`                                  | Mean amount                                                                                          |
| Late fees           | `features/invoices/services/lateFee.ts:72,141`                                              | Percentage of the outstanding amount                                                                 |
| Expense markup      | `features/expenses/services/expenseRebilling.ts:16`                                         | Amount plus markup                                                                                   |
| Unbilled work       | `features/dashboard/services/summarizeUnbilledWork.ts:44,57`                                | A second copy of time value and of markup                                                            |
| Retainer overage    | `features/recurringInvoices/services/retainerPool.ts:35,56`                                 | Overage value from float hours                                                                       |
| Overage line        | `features/recurringInvoices/jobs.ts`, `toOverageLineItems`                                  | Bills unrounded float hours, so the stored quantity times the price can differ from the stored total |
| Time value          | `features/timeTracking/services/timeEntryDuration.ts:34`                                    | Seconds times the hourly rate; also feeds reports, the API and the unbilled totals                   |
| Billed hours        | `features/invoices/services/billableConversion.ts:76`                                       | Seconds to hundredths of an hour                                                                     |
| Billable lines      | `features/invoices/services/billableConversion.ts`, `toTimeLineDraft`, `toExpenseLineDraft` | Hourly rate or marked-up expense becomes a unit price, now in major units                            |
| Billing preview     | `features/invoices/components/BillableWorkSheet/BillableWorkPreview.tsx:57,96`              | Recomputes the line gross in the component                                                           |
| Range filter        | `components/ui/DataTable/DataTableRangeFilter.tsx:22,25`                                    | Divides and multiplies by 100 with no currency                                                       |
| Demo seed           | `scripts/core/seedDemo/plan.ts:528,586,634-635,678,696,723,741,780-781,793`                 | Tax at 0.23, price splits, line totals                                                               |
| Demo seed output    | `scripts/core/seedDemo/runSeedDemo.ts:575`                                                  | Its own `Intl` formatter, dividing by 100                                                            |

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

- The range filters and the sort on totals: `features/invoices/overviewQueries.ts:138-139,269-270`,
  `features/proposals/overviewQueries.ts:114,228-229`, `features/creditNotes/queries.ts:246,379-380`
  and `features/clients/queries.ts:122,335-336`.
- The leading currency: `features/dashboard/services/currencyTotals.ts`, and the summaries of
  invoices, proposals, credit notes and clients.
- The bar widths in `features/clients/components/ClientsListPage/OutstandingBreakdown.tsx:37`.

**Not on the list because they are safe.** Additions and subtractions within one document or
currency stay integer arithmetic and need only the safe-range check. Shares, deltas and win rates on
the dashboard are display ratios, not money.

#### 7. Rules and docs

- `.agents/rules/money-and-dates.md`: the primitive and its default mode replace `Math.round`;
  helpers take a currency; `numeric` stays a string.
- `.agents/rules/database.md`: the scale table, including the two values with no column yet, and the
  removal of the advice to call `Intl.NumberFormat` directly.
- `.agents/rules/queries.md` and `.agents/agents/reviewer.md`, where they describe money conversion.
- CHANGELOG: the API change, the migration, how an abort reads, and the Stripe consequences above.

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
- `card-payments` (new): only the amount conversion at the Stripe boundary.
- `audit-trail` (`openspec/specs/audit-trail/spec.md`): the rescale entry.

## Spec impact

- Added, in `money`:
  - Currencies come from the ISO 4217 table, withdrawn codes included.
  - Amounts are stored in the currency's own minor unit.
  - Monetary arithmetic is exact and rounds once, half away from zero.
  - Displayed fraction digits follow the table, not `Intl` defaults.
  - Input that cannot be stored exactly is refused.
  - Amounts outside the safe integer range are refused.
  - API v1 returns unit prices and quantities as decimal strings.
- Added, in `card-payments`:
  - A card charge equals the amount the invoice shows, in every supported currency.
  - A currency or amount Stripe cannot represent exactly is not offered for card payment.
- Modified, in `audit-trail`: amounts recorded before the rescale entry are read at the old scale.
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

## Open questions

**Q1. What can an operator do when the migration aborts?** It will happen on real yen data. A 10 %
tax on 1,055 JPY was stored as `10550`, or 105.5 yen, which has no exact form, and an issued invoice
cannot be edited. Nothing is lost, but the new version does not start, because the container
migrates before it serves. Recommended: no override in this change. The error lists every row, and
`docs/operations/UPGRADE.md` shows how to list them before upgrading and how to correct each by
hand, so a person decides every changed figure. The alternative is an explicit operator setting that
rounds the listed rows; it is easier to use, but it alters issued documents in bulk.

**Q2. How do three-decimal currencies go to Stripe?** The current public documentation names the
five codes but no longer shows a rule for their amounts, and the zero-decimal list did not render
either. The Stripe CLI, which reads gated pages, is not installed here. Recommended: fail closed.
Card payment is offered only in currencies whose rule is confirmed, from the documentation read
while signed in or from a test-mode charge. Until then BHD, JOD, KWD, OMR and TND invoices show no
card payment, as does any zero-decimal code not confirmed. MGA needs particular care: ISO gives it
two decimals, and Stripe's own list decides how it is sent.

**Q3. How many decimals may a person type?** Forms accept two today. The columns will hold ten for a
unit price and six for quantities and percentages. Recommended: accept what the column stores and
refuse more, for unit prices, quantities and percentages. Without it, sub-cent prices exist only in
the database. Amounts accept the currency's exponent. Display shows at least the currency's digits
for a price and drops trailing zeros elsewhere.

**Q4. What happens to inherited amounts when a currency changes?** Hourly rates, budgets and the
late-fee settings take their currency from the project, client or instance. Today, moving a client
from EUR to JPY turns a 50.00 rate into 50 yen. With real minor units the stored `5000` would become
5,000 yen. Recommended: keep the number the user typed. The write that changes the currency rescales
the amounts that inherit it in the same transaction, and is refused when one does not convert
exactly. Logged time also takes its currency from the project, so a project's currency cannot change
while it has unbilled time.

**Q5. Does a fixed late fee apply to an invoice in another currency?** The fee and the cap are in
the instance's default currency, but they are charged as a bare number on any invoice: a 5.00 EUR
fee becomes 5 yen today and would become 500 yen after this change. Remit has no rates to convert
with. Recommended: charge a fixed fee only on invoices in the default currency, and skip the others
with a named reason. A percentage fee still applies everywhere, and its cap only in the default
currency.

## Gate 1

pending
