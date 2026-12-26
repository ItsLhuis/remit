# Money

The rules for currencies and amounts: which currencies a record can take, how many decimals each one
has, how an amount is computed without losing a minor unit, how amounts of several currencies are
compared, and how one is written for a reader or a file. What a form accepts is in `amount-input`.

## Status

draft

## Requirements

### Requirement: Currencies come from the ISO 4217 table, withdrawn codes included

The codes a record can take, the names they are listed under and their decimals SHALL come from one
ISO 4217 table that keeps withdrawn currencies.

- A write whose currency the user chooses SHALL accept only a code that has a minor unit and is
  either current and not a fund code, or the one the record already holds.
- A record whose currency is copied from another record SHALL get that currency, withdrawn or not.
- The helpers of `packages/core` that are given a currency SHALL refuse to show or parse an amount
  when the code is unknown or has no minor unit.

#### Scenario: The currencies on offer

- WHEN a user opens the currency list of a new record
- THEN it offers the current currencies by their ISO names, VND, XOF and OMR among them, and no
  withdrawn code, fund code or code without a minor unit, such as a metal

#### Scenario: A new record in a code it cannot take

- WHEN a client, or any other record whose currency the user chooses, is created in BGN, XAU or ZZZ
- THEN it is refused with a message and nothing is stored

#### Scenario: An edit of a record in a withdrawn currency

- WHEN the phone number of a client in BGN is changed
- THEN it is saved and the client stays in BGN, which its form offers again after another currency
  is picked

#### Scenario: An edit that moves a record to a withdrawn currency

- WHEN a client in EUR is saved in BGN, or one in BGN is saved in EEK
- THEN it is refused and the client keeps its currency

#### Scenario: A currency that nobody chose

- WHEN an invoice is raised from a proposal in BGN, or a payment is recorded on an invoice in BGN
- THEN the new record is in BGN

#### Scenario: A currency whose decimals are not two

- WHEN the number of decimals of JPY, KWD or CLF is looked up
- THEN it is 0, 3 or 4

#### Scenario: A currency withdrawn after an amount was recorded in it

- WHEN an amount in BGN is shown
- THEN it has the two decimals the lev had

#### Scenario: A code with no minor unit

- WHEN a helper is given a metal such as XAU, or a code that is not in the table, to show or parse
  an amount in
- THEN it fails, and never falls back to two decimals

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/currencies.test.ts` `packages/core/__tests__/format.test.ts` `packages/core/__tests__/money.test.ts` `apps/web/components/ui/__tests__/CurrencySelect.test.tsx` `apps/web/features/clients/components/__tests__/ClientForm.currency.test.tsx` `apps/web/features/clients/__tests__/mutations.integration.test.ts` `apps/web/features/leads/__tests__/mutations.integration.test.ts` `apps/web/features/invoices/__tests__/mutations.currency.integration.test.ts` `apps/web/features/invoices/__tests__/billing.integration.test.ts` `apps/web/features/proposals/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `apps/web/features/expenses/__tests__/mutations.integration.test.ts` `apps/web/features/settings/business/__tests__/mutations.integration.test.ts` `apps/web/features/setup/__tests__/mutations.integration.test.ts` `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/creditNotes/__tests__/mutations.integration.test.ts` `apps/web/features/payments/__tests__/mutations.integration.test.ts`

### Requirement: The core money operations are exact and round once

The money operations of `packages/core` SHALL compute from integers and decimal text, never from a
float, SHALL round once, half away from zero, and SHALL refuse a malformed value, a value with more
decimals than its kind allows and, except to compare it with another, an amount outside the safe
integer range. The exception to the rounding is an amount split over lines, whose shares SHALL be
rounded so that they add up to it.

#### Scenario: A price that floats round down

- WHEN a quantity of 0.29 is priced at 0.50
- THEN the line is 0.15, not 0.14

#### Scenario: Time at an hourly rate

- WHEN 2,934 seconds are priced at 95.00 an hour
- THEN the amount is 77.43

#### Scenario: An amount split over lines

- WHEN an amount is split over lines in proportion to their weights
- THEN the shares add up to the amount, and a tie for the last unit goes to the earlier line

#### Scenario: A result too large to hold

- WHEN the amount an operation would return is above 9,007,199,254,740,991 minor units
- THEN the operation fails instead of returning the nearest number

Enforced by: `packages/core/__tests__/decimal.test.ts` `packages/core/__tests__/money.test.ts`

### Requirement: Amounts in different currencies are compared in major units and never added

Where amounts of several currencies are sorted, filtered or ranked together, they SHALL be compared
by the number a person reads, not by the integer that is stored and not by what they are worth. No
total SHALL add amounts of different currencies.

- The filters on the totals of invoices, proposals and credit notes and on the balances of clients
  SHALL take their bounds in major units, decimals included, and apply them to every currency.
- A bound in the address of a page that is not an amount SHALL be left out, and the other one SHALL
  still apply.
- The dashboard, a report and the summaries of invoices, proposals, credit notes and clients SHALL
  lead with the currency whose total is the largest number, even when a total is too large to be an
  amount.

#### Scenario: A filter on the total

- WHEN the invoices are 500 JPY, 500.00 EUR and 5.00 EUR, and the list is filtered from 100 to 600
- THEN it shows 500 JPY and 500.00 EUR

#### Scenario: A filter with no minimum

- WHEN only a maximum of 5 is typed for the same invoices
- THEN the list shows 5.00 EUR

#### Scenario: A sort by amount

- WHEN invoices or expenses of 5.00 EUR, 500 JPY and 400.00 EUR are sorted by amount, the largest
  first
- THEN they read 500 JPY, 400.00 EUR and 5.00 EUR

#### Scenario: A summary of two currencies

- WHEN 400.00 EUR and 500 JPY are unpaid
- THEN the summary of the invoices leads with 500 JPY and says that there is another currency

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/money.test.ts` `apps/web/database/__tests__/majorUnits.integration.test.ts` `apps/web/database/__tests__/amountScale.integration.test.ts` `apps/web/lib/utils/__tests__/searchParams.test.ts` `apps/web/components/ui/DataTable/__tests__/DataTableRangeFilter.test.tsx` `apps/web/features/invoices/__tests__/invoiceOverview.integration.test.ts` `apps/web/features/invoices/components/ClientInvoicesPanel/__tests__/ClientInvoicesPanel.test.tsx` `apps/web/features/proposals/__tests__/proposalOverview.integration.test.ts` `apps/web/features/creditNotes/__tests__/queries.integration.test.ts` `apps/web/features/clients/__tests__/queries.integration.test.ts` `apps/web/features/expenses/__tests__/queries.integration.test.ts` `apps/web/features/dashboard/services/__tests__/currencyTotals.test.ts` `apps/web/features/reports/services/__tests__/reportTable.test.ts`

### Requirement: Amounts outside the safe integer range are refused

An amount SHALL NOT be stored or read when it is more than 9,007,199,254,740,991 minor units, of
either sign. Reading one SHALL fail, and SHALL NOT give the nearest number.

- A sum taken in SQL that decides or stores something SHALL fail in the same way. That is what was
  paid and what was credited on one invoice, from which its balance and its status follow.
- A total that is only shown SHALL be the nearest number instead, because amounts that are each
  valid can pass the range together: what a client owes, and the totals of a page or a report.
- A user action that meets an amount it cannot read SHALL save nothing, log a fault and answer with
  its general message, not with one about what was typed.
- An unreadable amount of the settings SHALL NOT stop a backup or the sending of a document.

#### Scenario: A stored amount outside the range

- WHEN an amount of an invoice is stored as 9,007,199,254,740,992 and the invoice is edited, or a
  payment is recorded on it
- THEN nothing is saved, the fault is logged, and the message says only that saving failed

<!-- prettier-ignore -->
Enforced by: `apps/web/database/__tests__/amountColumns.test.ts` `apps/web/database/__tests__/amountColumns.integration.test.ts` `apps/web/database/__tests__/storedAmount.test.ts` `apps/web/features/invoices/__tests__/mutations.discounts.integration.test.ts` `apps/web/features/contracts/__tests__/mutations.integration.test.ts` `apps/web/features/invoices/__tests__/queries.integration.test.ts` `apps/web/features/payments/__tests__/mutations.integration.test.ts` `apps/web/scripts/core/backup/__tests__/backup.integration.test.ts` `apps/web/features/timeTracking/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/clients/__tests__/queries.integration.test.ts` `apps/web/features/dashboard/__tests__/queries.integration.test.ts` `apps/web/features/reports/__tests__/queries.integration.test.ts`

### Requirement: Displayed digits follow the table

The formatters of `packages/core` SHALL show an amount with exactly the decimals the table gives its
currency, a unit price with at least those and at most ten, and a quantity or a percentage with at
most six and no trailing zeros. They SHALL NOT use the decimals `Intl` has for a currency. The
exception is the compact format, which SHALL show an amount of 10,000 major units or more, of either
sign, in the compact notation of the locale with at most one decimal.

In the CSV file of a report or of expenses, amounts and hours SHALL have a point before their
decimals whatever the locale, because they are values to sum. An amount SHALL have the decimals of
its currency there, and more only when it was stored with more. The tax rate of a report row is a
label, and SHALL read there as it does on the page, in the number format of the instance's locale.

#### Scenario: Currencies for which Intl shows other decimals

- WHEN an amount in HUF, IDR or COP is shown
- THEN it has two decimals

#### Scenario: Currencies with three decimals and with none

- WHEN 1.25 KWD and 500 JPY are shown
- THEN they read 1.250 and 500

#### Scenario: A large amount in the compact format

- WHEN 9,999.99 HUF, 10,000 JPY and 1,234,567.89 USD are shown in the compact format in English
- THEN they read 9,999.99, 10K and 1.2M

#### Scenario: A price below one minor unit

- WHEN a unit price of 0.0042 EUR is formatted
- THEN it reads 0.0042, and a unit price of 95 reads 95.00

#### Scenario: An amount with more decimals than its currency

- WHEN an amount stored as 500.50 in JPY is shown
- THEN it reads 501 on a page, and 500.50 in a CSV file

#### Scenario: Amounts in a CSV file

- WHEN an expense of 500 JPY and one of 1.250 KWD are exported to CSV
- THEN they read 500 and 1.250

#### Scenario: A total too large to hold

- WHEN a report whose amounts each fit adds up to more than the safe integer range
- THEN its page and its CSV file show the total

#### Scenario: Hours in a report

- WHEN a report whose rows are in JPY or KWD is exported to CSV
- THEN an hour and a half reads 1.50, whatever the currency of the row

#### Scenario: A tax rate in a report

- WHEN an instance whose locale is German exports tax of 9.98 charged at 9.975 % to CSV
- THEN the rate reads 9,975% and the tax 9.98

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/format.test.ts` `packages/core/__tests__/money.test.ts` `apps/web/features/expenses/services/__tests__/buildExpenseCsvRows.test.ts` `apps/web/features/reports/services/__tests__/buildReportCsvRows.test.ts` `apps/web/features/reports/__tests__/queries.integration.test.ts` `apps/web/features/reports/__tests__/mutations.integration.test.ts`

## How it works

`packages/core/currencies.ts` holds the table, `packages/core/decimal.ts` the exact decimals,
`packages/core/money.ts` the operations on amounts and `packages/core/format.ts` the formatters. The
`document-pricing` and `unbilled-work` capabilities price documents and work with them.

The schema of a form and that of its server action both refuse a code with no minor unit
(`hasCurrencyDigits`). The action then refuses a code a user cannot choose (`isSelectableCurrency`),
unless it is the one it reads from the row it is about to change; it takes nothing the browser says
about that row. Converting a lead creates its client through the client's own action. The public API
and the MCP server write no currency.

`CurrencySelect` offers `listSelectableCurrencies`, with the withdrawn code the edited record holds.
When the instance's default currency is a withdrawn one, the form of a new record, or of a client
that has no currency of its own, shows no currency as chosen, and saving is refused until the user
picks one.

A project copies the currency of its client when it is created or moved to that client. An invoice
copies that of the proposal, the unbilled work or the recurring schedule it is raised from, and a
credit note and a payment that of their invoice. None of these writes checks whether the currency
can still be chosen.

An amount is an integer. `getAmountDigits` says at which scale it is stored, and every helper that
reads or writes a stored amount in a currency asks it; today it is two decimals in every currency.
`getCurrencyDigits` says how many decimals the currency has. `toMajorUnits` turns an amount into the
decimal string that `Intl` formats.

`compareAmounts` compares two amounts, and `rankCurrencyTotals` orders a summary with it.
`toMajorUnitsSql` (`apps/web/database/majorUnits.ts`) does the same for the lists that PostgreSQL
sorts and filters. It takes the scale of each currency from `getAmountDigits` too.

Every amount column is an `amountColumn` (`apps/web/database/schema/helpers.ts`), which checks what
it reads and writes. It reads through `readStoredAmount` (`storedAmount.ts`), as every SQL sum but
the balance of a client does. That throws a `StoredAmountError`, which an action logs, unlike the
`UnsafeAmountError` of what was typed.

`formatCurrency`, `formatCompactCurrency` and `formatCentsForFile` also show a number that is not an
amount, such as the sum of many credit notes or of much unbilled work beyond the safe range, instead
of failing the page or the export that shows it. `compareAmounts` and `approximateMajorUnits`, which
gives the length of a bar, take one too. The other operations and `toMajorUnits` refuse such a
number.

Every page, document, report and CSV file shows quantities and percentages without trailing zeros.
The public API returns a percentage as a number, which holds every one. A data export holds the text
of the column as it is.

## Decisions

### D1: Remit holds its own currency table

ISO 4217 is what an invoice, a tax authority and a payment provider agree on. Rejected: the decimals
of `Intl`, which come from CLDR and are 0 for HUF, IDR, COP and others that ISO gives 2; a table in
the database, which would be a second copy to keep in step.

### D2: Exact decimals on BigInt, with no dependency

Multiplying, dividing and rounding decimal text takes a few short functions, and `Intl` formats a
decimal string without a float. Rejected: floats, which round 0.29 × 0.50 down; a decimal library,
which would travel to the browser for the same few functions.

### D3: Half away from zero

It is the rounding EN 16931 states and the one a calculator shows. Rejected: `Math.round`, which
takes -2.5 to -2, so a credit note would not mirror its invoice.

### D4: One function owns the stored scale

Parsing, formatting and comparing agree only when they read the scale from the same place. Rejected:
a scale stored beside each amount, or a constant at each call site.

### D5: A withdrawn currency stays with what already holds it

A client whose currency is withdrawn, as the lev was, still has a phone number to correct and
invoices to settle. Rejected: refusing every write in it, which would freeze those records;
accepting it on a new record, which would start new business in a currency that has ended.

## Known limits

- GAP-8: Every amount is stored in hundredths, whatever the minor unit of its currency.
