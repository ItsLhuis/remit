# Money

The rules for currencies and amounts: which currencies there are, how many decimals each one has,
how an amount is computed without losing a minor unit, how amounts of several currencies are
compared, and how one is written for a reader or a file. What a form accepts, and which currency a
record can take, is in `amount-input`.

## Status

verified

## Requirements

### Requirement: Currencies come from the ISO 4217 table, withdrawn codes included

The codes a record can take, the names they are listed under and their decimals SHALL come from one
ISO 4217 table that keeps withdrawn currencies. The helpers of `packages/core` that are given a
currency SHALL refuse to show or parse an amount when the code is unknown or has no minor unit.

#### Scenario: A currency withdrawn after an amount was recorded in it

- WHEN an amount in BGN is shown
- THEN it has the two decimals the lev had

#### Scenario: A code with no minor unit

- WHEN a helper is given a metal such as XAU, or a code that is not in the table, to show or parse
  an amount in
- THEN it fails, and never falls back to two decimals

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/currencies.test.ts` `packages/core/__tests__/format.test.ts` `packages/core/__tests__/money.test.ts` `apps/web/components/ui/__tests__/CurrencySelect.test.tsx`

### Requirement: An amount is stored in the minor unit of its currency

An amount SHALL be stored as an integer in the minor unit that ISO 4217 gives its currency.

#### Scenario: Currencies with two decimals, with none and with three

- WHEN 12.34 EUR, 500 JPY or 1.250 KWD is saved as an invoice, a payment, an expense or the budget
  of a project
- THEN it is stored as 1234, 500 or 1250

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/money.test.ts` `apps/web/database/__tests__/storedScale.integration.test.ts` `apps/web/database/__tests__/amountScale.integration.test.ts`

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
Enforced by: `packages/core/__tests__/money.test.ts` `apps/web/database/__tests__/majorUnits.integration.test.ts` `apps/web/database/__tests__/amountScale.integration.test.ts` `apps/web/lib/utils/__tests__/searchParams.test.ts` `apps/web/components/ui/DataTable/__tests__/DataTableRangeFilter.test.tsx` `apps/web/features/invoices/services/__tests__/summarizeInvoices.test.ts` `apps/web/features/invoices/__tests__/invoiceOverview.integration.test.ts` `apps/web/features/invoices/components/ClientInvoicesPanel/__tests__/ClientInvoicesPanel.test.tsx` `apps/web/features/proposals/services/__tests__/summarizeProposals.test.ts` `apps/web/features/proposals/__tests__/proposalOverview.integration.test.ts` `apps/web/features/creditNotes/services/__tests__/summarizeCreditNotes.test.ts` `apps/web/features/creditNotes/__tests__/queries.integration.test.ts` `apps/web/features/clients/services/__tests__/summarizeClients.test.ts` `apps/web/features/clients/__tests__/queries.integration.test.ts` `apps/web/features/expenses/__tests__/queries.integration.test.ts` `apps/web/features/dashboard/services/__tests__/currencyTotals.test.ts` `apps/web/features/reports/services/__tests__/reportTable.test.ts`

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
decimals whatever the locale, because they are values to sum. The tax rate of a report row is a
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

`getAmountDigits` says at which scale an amount is stored, and every helper that reads or writes one
asks it. `toMajorUnits` turns an amount into the decimal string that `Intl` formats.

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

### D5: Compare the numbers a person reads

A reader sees a number beside a code, so 500 JPY ranks above 5.00 EUR, and a filter from 100 to 600
means those numbers in every currency. Rejected: comparing the stored integers, which are 500 for
both; comparing by worth, for which Remit has no exchange rates.

### D6: An amount that cannot be read fails, a total that is only shown does not

No write accepts an amount outside the safe integer range, so a stored one is a fault, and its
nearest number would be charged or paid without a trace. It is logged, because nothing the user
typed is wrong. A total can pass the range when every amount in it is valid. Rejected: the nearest
number everywhere, which changes an amount and tells nobody; refusing such a total too, which takes
down the page or the export that shows it.

### D7: Only eight codes of the withdrawn list have decimals

The ISO list of withdrawn codes gives no decimals. The table fills in the two that ANG, BGN, EEK,
HRK, LTL, LVL, SLL and VEF had. A currency withdrawn after the lists the table was taken from keeps
its own, because the amounts stored in it cannot be read without them. Rejected: two decimals for
every code of that list, because a wrong guess reads and charges an amount at the wrong scale, and
nothing downstream could tell.

## Known limits

- GAP-150: the audit entries of invoices, late fees, recurring invoices and card payments hold an
  amount and no currency.
- GAP-177: a client's default rate that cannot be read fails every document and email of that
  client.
