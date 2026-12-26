# money-precision — tasks

Each task is one commit whose body contains `Change: money-precision, task <n>`. Tick the box in the
same commit. A ticked box is a claim; `next-step` checks it against `git log`.

Integration tests need `pnpm database:test:up` and `pnpm database:test:migrate`. `IT` below stands
for `pnpm --filter @remit/web exec vitest run --config vitest.integration.config.ts`. `RESET` stands
for `pnpm database:test:down`, `pnpm database:test:up` and `pnpm database:test:migrate`, which
recreate the test database empty. No task touches the development database. Paths are under
`apps/web/` unless they start at the root. Each task also passes `pnpm lint` and `pnpm typecheck`.

**The one ordering rule.** Until task 21 every amount is written in hundredths and `getAmountDigits`
returns 2 for every currency. Task 21 changes the scale in one commit. No other task may read an
amount's scale from anywhere but `getAmountDigits`, and none may write an amount at the ISO exponent
before task 21. Until then every rescale between two currencies is exact, so the refusals that tasks
16 to 18 build are proven in task 21.

**No existing data.** No task converts a stored row, supports an earlier shape, or adds an upgrade
step or an upgrade note (`AGENTS.md`, owner decision 2).

"Spec:" names the requirement a task adds or extends, with `write-spec`. Task 3 creates
`openspec/specs/money/spec.md`, task 4 `card-payments` and task 9 `currency-inheritance`. Task 8
creates `unbilled-work`, task 10 `document-pricing` and task 15 `amount-input`, because `money`
would pass the 300-line limit, and task 18 `currency-changes`, because `currency-inheritance` would.
Each is `draft`.

## Core

- [x] 1. Add the ISO 4217 table to `packages/core`
  - Do:
    - `packages/core/currencies.ts`: code, numeric code, ISO name, exponent (null when ISO gives
      none), fund flag and withdrawal month, from the SIX lists the proposal dates. The header names
      both lists and dates, and says why ANG, BGN, EEK, HRK, LTL, LVL, SLL and VEF carry an exponent
      of 2.
    - `getCurrency`, `getCurrencyDigits` (throws for an unknown code or one with no exponent),
      `isSelectableCurrency` and `listSelectableCurrencies(currentCode)`, which adds the current
      code when it is withdrawn. Export them from `index.ts`.
    - Add `currencies.ts` to the file list in `.agents/rules/architecture.md`.
  - Done when: tests pin the exponent of every code whose exponent is not 2, the eight withdrawn
    codes, a metal and an unknown code throwing, funds and withdrawn codes not selectable, and no
    duplicate code or numeric code among current entries.
  - Verify: `pnpm exec vitest run packages/core/__tests__/currencies.test.ts tests/docs`

- [x] 2. Add exact decimal arithmetic to `packages/core`
  - Do:
    - `packages/core/decimal.ts` on BigInt: `parseDecimal`, `multiplyDecimals`, `roundQuotient` with
      `halfAwayFromZero` (default) and `halfEven`, and a normalizer that drops trailing zeros.
    - In `money.ts`, the operations of design "Core modules" that take the number of digits as an
      argument: price a line, percentage of an amount, prorate by an integer ratio,
      largest-remainder allocation with ties to the earlier line, and `toSafeAmount`.
  - Done when: `0.29 × 50` cents gives 15, 2,934 seconds at 95.00 gives 77.43, -2.5 rounds to -3, a
    result beyond the safe range throws, an allocation always sums to its amount, and a malformed or
    too precise decimal is refused.
  - Verify:
    `pnpm exec vitest run packages/core/__tests__/decimal.test.ts packages/core/__tests__/money.test.ts`

- [x] 3. Give every helper a currency, on one stored scale
  - Do:
    - `getAmountDigits(currency)` in `money.ts`. It returns 2 for every currency in the table and
      throws for the others.
    - `parseAmountToCents`, `isValidAmount` and `formatCentsForInput` take an optional `currency`;
      without it they keep today's result. Add the amount-to-decimal, rescale and cross-currency
      comparison operations.
    - `format.ts`: `formatCurrency` and `formatCompactCurrency` take digits from the table and pass
      `Intl` a decimal string. Add formatters for a unit price, a quantity and hundredths of an
      hour, and let `formatPercentage` show six decimals from a decimal string.
    - `buildReportCsvRows.ts` prints hours with the hours formatter.
    - Spec: create `openspec/specs/money/spec.md` with the table, exact arithmetic and displayed
      digits.
  - Done when: HUF, IDR and COP show two decimals, KWD three and JPY none; a yen report prints 1.50
    hours as `1.50`; no call site changed its result for a two-decimal currency.
  - Verify:
    `pnpm exec vitest run packages/core apps/web/features/reports/services tests/docs/openspec.test.ts`

## Before the switch

- [x] 4. Convert Stripe amounts through one adapter (closes GAP-145)
  - Do:
    - `features/payments/services/stripeAmount.ts` with the rules of proposal section 5, and its use
      in `stripeCheckout.ts` and `stripeWebhook.ts` as design "Stripe" states: the two refusals and
      the metadata of `payment.stripe.rejected`.
    - `publicQueries.ts`: `stripeConfigured` is false when the outstanding amount cannot be charged.
    - The scale agreement test (design "One function owns the stored scale"), written with typed
      amounts and never with stored integers.
    - Spec: create `openspec/specs/card-payments/spec.md` with both requirements. Remove the GAP-145
      row from `openspec/backlog.md`.
  - Done when:
    - Tests show the `unit_amount` sent for 500 JPY, 5 UGX, 5 ISK, 12.34 EUR and 7 MGA, and the
      webhook storing what the invoice asked for in each.
    - 7.50 MGA, KWD and IQD offer no card payment on the public page and open no session.
    - A webhook amount that does not convert, or has no rule, is rejected and audited with Stripe's
      integer and currency.
    - A test pins every code that is offered card payment.
  - Verify: `pnpm exec vitest run apps/web/features/payments/services tests/docs` and
    `IT features/payments features/invoices/__tests__/publicInvoice.integration.test.ts`

- [x] 5. Choose and validate currencies from the table
  - Do:
    - `CurrencySelect` renders `listSelectableCurrencies` with ISO names. `CountrySelect` keeps
      `country-data-list`.
    - Every currency schema (clients, leads, invoices, proposals, recurring invoices, expenses,
      regional defaults, setup) accepts a code with an exponent. Each action refuses one that is not
      selectable unless the row already holds it.
    - Spec: extend the table requirement in `money` with which codes a write accepts.
  - Done when: a new client in BGN, XAU or ZZZ is refused; an existing BGN client saves a new phone
    number; the list offers VND, XOF and OMR, and EEK only as a current value.
  - Verify:
    `pnpm exec vitest run packages/core apps/web/features/clients apps/web/features/setup apps/web/features/proposals`
    and `IT features/clients features/leads features/settings/business features/setup`

- [x] 6. Price invoices with exact arithmetic
  - Do:
    - `calculateInvoiceTotal.ts` takes quantity, unit price and percentages as decimal strings and
      the invoice's currency, and uses the core operations. The steps and their comment stay.
    - Its callers pass column text: `queries.ts`, `invoiceWrites.ts`, `conversion.ts`, `billing.ts`,
      `systemWrites.ts`, `mutations.ts` and `invoiceDiscount.ts`. The schema returns decimal strings
      for quantity and percentages. The unit price goes through the amount-to-decimal helper until
      task 11.
    - `InvoicePricingSection.tsx` previews through the same function.
  - Done when: the calculator tests include the `0.29 × 50` case, a document discount split that
    floats get wrong, a JPY and a KWD invoice, and lines that sum to the total in each. No
    `Math.round` or `Number(` on a quantity, price or percentage remains in `features/invoices`,
    `lateFee.ts` and `billableConversion.ts` aside.
  - Verify: `pnpm exec vitest run apps/web/features/invoices apps/web/features/recurringInvoices`
    and `IT features/invoices features/recurringInvoices`

- [x] 7. Price proposals and credit notes with exact arithmetic
  - Do: the same for `calculateProposalTotal.ts`, `calculateCreditNoteTotal.ts`, their callers,
    schemas and pricing sections, and the mean in `summarizeCreditNotes.ts`.
  - Done when: both calculators carry the cases of task 6, and a converted proposal has the totals
    of its invoice in EUR, JPY and KWD.
  - Verify: `pnpm exec vitest run apps/web/features/proposals apps/web/features/creditNotes` and
    `IT features/proposals features/creditNotes features/invoices`

- [x] 8. Price time, expenses and retainers with exact arithmetic
  - Do:
    - `timeEntryDuration.ts`, `expenseRebilling.ts`, `billableConversion.ts` and `retainerPool.ts`
      use the core operations. The dashboard and reports read markup as a decimal string.
    - `features/invoices/billing.ts` stops converting the hourly rate and the markup of the work it
      bills with `Number(`.
    - `summarizeUnbilledWork.ts` imports time value and markup through the services doors and drops
      its copies.
    - Retainer overage follows design "Arithmetic": seconds, rounded once to hundredths of an hour,
      and no line when that is zero.
    - `BillableWorkPreview.tsx` prices lines with the core operation.
  - Done when: 2,934 seconds at 95.00 is 77.43 on the time list, the report, the API and the
    dashboard; an overage line's quantity times its price is its stored total; 10 seconds of overage
    generate an invoice with no overage line.
  - Verify:
    `pnpm exec vitest run apps/web/features/timeTracking apps/web/features/expenses apps/web/features/dashboard apps/web/features/recurringInvoices apps/web/features/invoices`
    and
    `IT features/invoices features/recurringInvoices features/dashboard features/reports features/api`

- [x] 9. Charge late fees only in the currency they are set in
  - Do:
    - `assessLateFee` takes both currencies, rounds once with the core operation, and gains
      `fixed_fee_other_currency` and `capped_fee_other_currency`, checked last (design "Late fees").
    - `lateFees.ts` reads the default currency with the policy, selects the invoice's, and logs one
      line per reason with the invoice ids. The audited percentage is the normalized decimal.
    - `adjustInvoiceLateFee` and the sweep in `lateFees.ts` refuse a fee that takes the invoice's
      total outside the safe integer range. The adjustment answers with a message about the fee, not
      `amountTooLarge`, which speaks of quantities and prices. The sweep skips that invoice with a
      reason of its own and goes on with the others.
    - Spec: create `openspec/specs/currency-inheritance/spec.md` with the late-fee requirement. In
      `money`, widen the refusal of an invoice too large to hold to late fees and drop the
      exception.
  - Done when: tests cover a fixed fee, a capped percentage and an uncapped percentage, each on an
    invoice in the default currency and in another. The skipped ones write nothing and are logged.
    An invoice inside its grace period still reports `within_grace`. A fee that would take the total
    beyond the safe integer range, adjusted or charged by the sweep, is refused and changes nothing.
  - Verify: `pnpm exec vitest run apps/web/features/invoices/services tests/docs/openspec.test.ts`
    and
    `IT features/invoices/__tests__/lateFees.integration.test.ts features/invoices/__tests__/lateFeeAdjustment.integration.test.ts`

- [x] 10. Widen quantities, percentages and exchange rates
  - Do:
    - Schema scales from proposal section 1, with `pnpm database:generate`.
    - The three render-data services, the line-item tables, `InvoiceLateFeeCard.tsx`, the billing
      sheet and the tax-rate list print quantities and percentages through the core formatters.
    - Quantities and percentages accept six decimals and refuse more: documents, tax rates (no
      `toFixed(2)`), expense markup (below 1000) and the late-fee percentage. Forms show stored
      values without trailing zeros.
    - The same schemas refuse more whole digits than the column holds, with a field error. Today
      such a quantity reaches the insert and fails with the generic message and a logged error.
    - A credit note's PDF prints the discount of its lines. `creditNoteRenderData.ts` leaves it
      blank, on the belief that a credit note line has none.
    - Spec: `money`, input that cannot be stored exactly is refused. How a document is priced moves
      to a new `document-pricing`, with what a line shows.
  - Done when: a line of 1.234567 hours at 9.975 % round-trips through the form, the PDF data and
    the API; seven decimals are refused in each form; "2.000000" and "23.000000%" appear nowhere.
  - Verify: `RESET`,
    `pnpm exec vitest run apps/web/features/invoices apps/web/features/proposals apps/web/features/creditNotes apps/web/features/expenses apps/web/features/settings apps/web/database`
    and `IT features/invoices features/proposals features/creditNotes features/settings`

- [x] 11. Store a line's unit price as a major-unit decimal
  - Do:
    - The two generated migrations of design "Numeric columns". Never hand-edit generated output.
    - Move every reader and writer of `line_items` to `unitPrice`, a decimal string: the documents,
      billing, the invoice a recurring schedule generates, `exportSubgraphTables.ts`,
      `database/dataClasses/lineItems.ts`, `seedDemo`, and the factories and fixtures.
    - Unit prices on invoices, proposals and credit notes accept ten decimals and refuse more, or
      more whole digits than the column holds. Documents print at least the currency's digits.
    - The live previews read ten decimals (`readTypedUnitPrice`). Otherwise 0.0042 previews as zero
      while the server stores it, and the type checker cannot tell.
    - API v1 returns `unitPrice` and `quantity` as decimal strings, with the OpenAPI text and the
      MCP instructions to match.
    - Spec: `document-pricing`, the API requirement. `money`, unit prices in the input one.
  - Done when: 0.0042 × 12,345 is billed as 51.85; the API returns `"0.0042"`; outside the
    migrations, `git grep -niE "unit_?price_?cents" -- apps packages tests` finds only the recurring
    blueprint.
  - Verify: `RESET`, `pnpm exec vitest run apps/web/features apps/web/scripts apps/web/database` and
    `IT database features/invoices features/proposals features/creditNotes features/recurringInvoices features/api features/mcp features/dataExport scripts/core/seedDemo`

- [x] 12. Store recurring lines as decimals
  - Do: the blueprint schema, the recurring form, `buildBlueprint.ts`, `jobs.ts`, the demo seed and
    the fixtures. A blueprint holds `unitPrice`, `quantity` and percentages as decimal strings; its
    fixed discount stays an amount. The column is jsonb, so there is no migration. Saving a schedule
    whose invoice would be too large to hold is refused with the message an invoice gives; today
    only its job fails.
  - Done when: a schedule priced at 0.0042 for 12,345 units generates an invoice of 51.85; an
    oversized schedule is refused and changes nothing;
    `git grep -niE "unit_?price_?cents" -- apps packages tests` finds only migrations.
  - Verify: `pnpm exec vitest run apps/web/features/recurringInvoices apps/web/scripts` and
    `IT features/recurringInvoices scripts/core/seedDemo`

- [x] 13. Store a currency on every project
  - Do:
    - `projects.currency` becomes NOT NULL, with `pnpm database:generate`.
    - Billing, tasks, time tracking, projects, the dashboard and reports read `projects.currency`
      alone.
    - `clients/queries.ts` resolves a client with no currency to the instance default in all three
      places that say `"EUR"`, so a new project takes the right one. The client form still learns
      that the row holds no currency, or an edit under a withdrawn default would be refused.
    - `updateProject` leaves the currency alone unless the client changes.
    - Spec: `currency-inheritance`, a project keeps its own currency.
  - Done when: with a USD default, a new project of a client with no currency stores USD; saving a
    project after its client's currency changed keeps the project's.
  - Verify: `RESET`,
    `IT database features/projects features/clients features/tasks features/timeTracking features/dashboard features/reports features/invoices`

- [x] 14. Parse amounts in the currency the payload names
  - Do: for invoices, proposals, recurring invoices, expenses and clients, follow design "Where a
    typed amount becomes minor units". Schemas keep amounts as strings and check the digits against
    the payload's currency, actions convert, and forms render stored amounts with the row's
    currency, the live previews included. Zod runs an object refinement even when the currency field
    failed, so the digits check first asks `hasCurrencyDigits`. Add the message naming the
    currency's decimals to `lib/i18n`. Spec: amounts in the input requirement of `money`.
  - Done when: `12.345` is refused as a field error in each form, and the message comes from the
    core digits; the schemas tests show amounts leaving the schema as strings; an amount beyond the
    safe integer range is refused and changes nothing; a form test shows that editing a client in a
    withdrawn currency offers it.
  - Verify:
    `pnpm exec vitest run apps/web/features/invoices apps/web/features/proposals apps/web/features/recurringInvoices apps/web/features/expenses apps/web/features/clients`
    and
    `IT features/invoices features/proposals features/recurringInvoices features/expenses features/clients`

- [x] 15. Parse amounts in the currency the database holds, and require it everywhere
  - Do:
    - Projects, tasks, time entries, payments, credit notes, the late-fee adjustment and the
      invoicing settings convert in the action, with the currency read from the row's owner.
    - CSV exports and reports pass each row's currency.
    - A timer whose value is refused when it stops gets a message of its own: an owner deletes it
      and the time is logged by hand. Today it says to lower the rate, which a running entry does
      not allow.
    - Make `currency` required on `parseAmountToCents`, `isValidAmount` and `formatCentsForInput`,
      and delete the path without it.
  - Done when: `pnpm typecheck` passes with the argument required, and a form that claims another
    currency than the database holds changes nothing about what is stored. An amount or a rate
    beyond the safe integer range is refused at every write, so neither the API nor a CSV export can
    meet one.
  - Verify:
    `pnpm exec vitest run packages/core apps/web/features/projects apps/web/features/tasks apps/web/features/timeTracking apps/web/features/payments apps/web/features/creditNotes apps/web/features/settings apps/web/features/reports`
    and
    `IT features/projects features/tasks features/timeTracking features/payments features/creditNotes features/settings`

- [x] 16. Resolve inherited rates into the project's currency
  - Do:
    - `resolveHourlyRate` takes the currencies of the client and settings rungs and rescales the
      winning rate, or reports that it does not convert (design "Currency inheritance", P1).
    - Time entry and task writes read currencies and rates inside the transaction that writes, after
      taking the settings, client and project rows `FOR SHARE` in that order.
    - Spec: `currency-inheritance`, an inherited rate keeps its number.
  - Done when: with rates typed as 50.00 in EUR, time on a JPY project resolves to the amount JPY
    parses from `50`; a zero rate still wins its rung; a rate changed while time is being logged is
    read whole, old or new.
  - Verify: `pnpm exec vitest run apps/web/features/timeTracking` and
    `IT features/timeTracking features/tasks`

- [x] 17. Change a client's or a project's currency without changing what was typed
  - Do:
    - `updateProject` and `updateClient` as design "Currency inheritance" states: the lock order,
      any time entry (trash included) fixing the project, the move of budgets, rates and task rates,
      the refusal naming the record, and the audit entries in the transaction.
    - Emit `project.updated` for each moved project after the commit.
    - Spec: `currency-inheritance`, changing a currency keeps the number typed, and logged time
      fixes its project's currency.
  - Done when: integration tests cover a client change with timed and untimed projects, trashed
    projects and tasks, a project with time refused a client in another currency, and a timer
    started while the currency changes, in both orders.
  - Verify: `IT features/clients features/projects`

- [x] 18. Change the instance default without changing what was typed
  - Do: one write behind `saveRegionalDefaultsSettings` and `saveBusinessProfile`, as design
    "Currency inheritance" states, with `settings.defaultCurrency.changed` in `AuditEventMap`.
    `saveInvoicingSettings` locks the settings row before it parses. Spec: the instance default in
    the currency-change requirement.
  - Done when: tests show the three settings amounts and the rates of following clients rescaled,
    clients with their own currency and every project unchanged, and one audit entry.
  - Verify:
    `IT features/settings/business features/settings/invoicing features/setup features/projects`

- [x] 19. Compare and add amounts of different currencies correctly
  - Do: design "Comparing and adding currencies":
    - `database/majorUnits.ts`, the four range filters, the sorts on totals and on expense amounts,
      `DataTableRangeFilter`, the dashboard's leading currency, the four summaries and the bar
      widths. Add the SQL to the scale agreement test.
    - A client's balance, health, trend and summary per invoice currency (P8), in the list, the
      detail page and API v1.
    - Spec: `money`, amounts in different currencies are compared in major units and never added.
  - Done when: a filter typed as 100 to 600 finds 500 JPY and 500.00 EUR and not 5.00 EUR; sorting
    invoices or expenses by amount puts 500 JPY above 5.00 EUR; a JPY client with 500.00 EUR and 300
    JPY unpaid shows 300 JPY, reads as owing, is found by the owing filter and counts once, and the
    summary band shows both currencies.
  - Verify:
    `pnpm exec vitest run apps/web/features/dashboard apps/web/features/clients apps/web/features/invoices apps/web/features/proposals apps/web/features/creditNotes apps/web/lib/utils`
    and
    `IT database/__tests__/amountScale.integration.test.ts features/invoices features/proposals features/creditNotes features/clients features/expenses features/api`

- [x] 20. Refuse amounts beyond the safe integer range where they are read
  - Do: `amountColumn` in `database/schema/helpers.ts` for every `*_cents` column, and
    `toSafeAmount` around every SQL sum of amounts, as design "Safe integers" states. A total that
    JavaScript adds only to show it stays as the specs say, because valid values can pass the range
    together. An action must not answer a stored amount that is out of range with the message about
    what was typed: that one is a fault, and is logged. Spec: `money`, amounts outside the safe
    integer range are refused.
  - Done when: `pnpm database:generate` reports no change; reading an amount or a sum above
    9,007,199,254,740,991 throws; a test fails if a `_cents` column uses another builder; an action
    that meets such a row logs it and gives the generic error.
  - Verify: `pnpm database:generate`, `pnpm exec vitest run apps/web/database` and
    `IT database features/invoices features/payments features/clients features/dashboard features/reports`

## The switch

- [x] 21. Store every amount at its currency's exponent (closes GAP-8)
  - Do, in one commit:
    - `getAmountDigits` returns the ISO exponent. No call site changes.
    - Fixtures, factories and tests that name a stored integer of another exponent move to the new
      scale.
    - `scripts/core/seedDemo` states its amounts in major units, parses them in the row's currency,
      derives lines and totals with the core operations, and prints money with the core formatter.
      No rounding or division by 100 of its own remains.
    - The tests that mock `rescaleAmount` through `tests/support/isoRescale.ts`, which stands for
      this scale, drop the mock, and the file is deleted.
    - Spec: `money`, the stored scale. Remove the GAP-8 row, and that limit from `money`,
      `amount-input`, `card-payments`, `currency-inheritance`, `currency-changes`, `unbilled-work`
      and `document-pricing`.
  - Done when:
    - The scale agreement test passes unchanged.
    - An integration test stores a typed 500 JPY as `500`, 1.250 KWD as `1250` and 12.34 EUR as
      `1234`, through a document, a payment, an expense and a project budget.
    - The invoice page shows a fixed late fee charged in JPY as the policy states it.
    - The moves of tasks 17 and 18 rescale: 50.00 in EUR is stored as `50` once in JPY and as
      `50000` once in KWD, for a project's budget and rate, a task's rate, a following client's rate
      and the three settings amounts, trash included.
    - The refusals of tasks 16 to 18 hold: a rate typed as 49.50 in EUR refuses time on a JPY
      project with no rate of its own, and a client or an instance default moved to JPY with a 49.50
      budget, task rate or late fee is refused, names the record and changes nothing.
    - Seeding the test database succeeds, and every seeded document's totals are the sums of its
      lines. Today they are not: an invoice's total taxes its zero-rated line.
  - Verify: `RESET`, then `pnpm test` and `pnpm test:integration`, since every feature changes scale
    here

## After the switch

- [x] 22. State the rules and the changes a user sees
  - Do:
    - `.agents/rules/money-and-dates.md`, `database.md`, `queries.md` and `architecture.md`, and
      `.agents/agents/reviewer.md` (with `write-skill`), as proposal section 9 lists.
      `docs/architecture/ARCHITECTURE.md` where it states how money is stored.
    - `CHANGELOG.md` Unreleased, under Added, Changed and Fixed: correct amounts and card charges in
      every currency, prices below a cent, the API change, and the currency-change, client-balance
      and late-fee behaviour. No entry under Upgrade notes.
    - Read the seven specs against the code.
  - Done when: `git grep -nE "Math\.round|/ 100\b" -- apps/web packages` shows no money left outside
    `packages/core`; no rule tells a reader to use `Math.round`, `Number(...)` or `Intl` for money.
  - Verify:
    `git grep -nE "Math\.round|Number\(" -- .agents/rules/money-and-dates.md .agents/rules/queries.md`
    prints nothing, `pnpm exec prettier --check .agents CHANGELOG.md docs openspec` and
    `pnpm exec vitest run tests/docs`

## Closing

- [x] 23. Fix what the review of the whole change found
  - Do:
    - `money`: anchor the summaries of invoices, proposals and credit notes to the scenario of a
      summary in two currencies. Record the decisions no spec states: amounts compare by the number
      read and not by worth, a stored amount that cannot be read fails while a total that is only
      shown is the nearest number, and which withdrawn codes have decimals. The spec is at its size
      limit, so trim it first and leave room for its known limits.
    - `currency-inheritance`: record that saving a client stores the currency the form shows.
    - `currency-changes`: a project named by an invoice, an expense, a contract, a schedule or a
      proposal cannot move to another client at all, whatever the currencies.
    - `audit-actors`: anchor the refusals of a client edit and of a project edit, and test that a
      project is not created when its audit entry cannot be written. Its decision D2 cites a removed
      document.
    - Comments and `docs/architecture/ARCHITECTURE.md` where they say how a schedule marks billed
      time, that what a client owes is one figure, that a project overrides a currency, and that an
      expense is rebilled in cents.
  - Done when: every requirement of the seven specs and the edited scenario of `audit-actors` names
    a test that fails without it; each sentence holds; no spec passes its size limit.
  - Verify: `pnpm exec vitest run tests/docs apps/web/features` and
    `IT features/projects features/clients`
