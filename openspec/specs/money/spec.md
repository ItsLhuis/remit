# Money

The rules for currencies and amounts: which currencies a record can take, how many decimals each one
has, how many a quantity, a unit price or a percentage can have, how an amount is computed without
losing a minor unit, and how it is written for a reader, an input or a file.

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
decimals than its kind allows and an amount outside the safe integer range. The exception to the
rounding is an amount split over lines, whose shares SHALL be rounded so that they add up to it.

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

#### Scenario: Amounts in two currencies

- WHEN 500 JPY is compared with 5.00 EUR
- THEN 500 JPY is the larger, because the numbers are compared in major units and not converted

Enforced by: `packages/core/__tests__/decimal.test.ts` `packages/core/__tests__/money.test.ts`

### Requirement: Input that cannot be stored exactly is refused

A quantity, a unit price or a percentage, and an amount in a form that names its currency, SHALL be
stored exactly as it was typed or refused with a message on its field. It SHALL NOT be rounded.

- The quantity of a line of an invoice, a proposal, a credit note or a recurring schedule SHALL be
  above zero, with at most 14 digits before the decimal point and six after it.
- The unit price of such a line SHALL be 0 or more, with at most 18 digits before the decimal point
  and ten after it, whatever the currency.
- The percentage of a tax rate, a late fee, or a discount on one of those four SHALL be from 0 to
  100, with at most six decimals.
- The markup of an expense SHALL be 0 or more and below 1000, with at most six decimals.
- An amount on an invoice, a proposal, a recurring schedule, an expense or a client SHALL be 0 or
  more, inside the safe integer range and with at most the decimals of the currency the form names,
  trailing zeros included. The message SHALL say how many decimals can be stored.
- A discount SHALL have the value its kind names. One typed for another kind is not checked.
- Changing the currency or a discount's kind SHALL check what was typed again and leave it as it is.
- A form SHALL show a stored quantity or percentage without trailing zeros, a stored amount with the
  decimals of its currency and a unit price with at least those, in text it accepts back.
- The buttons of a number field SHALL add and take off its step exactly, so 0.2 and 0.01 make 0.21.

#### Scenario: Six decimals

- WHEN a line of 1.234567 hours taxed at 9.975 % is saved on an invoice
- THEN the invoice, its document and the API give back 1.234567 and 9.975, and saving the form again
  changes nothing

#### Scenario: A price below a cent

- WHEN a line at 0.0042 EUR is saved on an invoice, a proposal or a recurring schedule, and another
  at 95
- THEN its form shows 0.0042 and 95.00, and saving it again changes nothing

#### Scenario: One decimal too many

- WHEN a quantity of 1.2345678, a percentage of 9.1234567 or a price of 0.00000000001 is entered
- THEN it is refused with a message that names the limit, and nothing is stored

#### Scenario: An amount with more decimals than its currency

- WHEN a fixed discount, an overage rate, an expense or a client's rate is entered as 12.345 in EUR
  or as 500.00 in JPY
- THEN it is refused with a message that EUR takes two decimals or JPY none, and nothing is stored

#### Scenario: A currency chosen after the amount

- WHEN an expense is entered as 12.34 in EUR and its currency is then changed to JPY
- THEN the amount still reads 12.34, and is refused until it or the currency is corrected

#### Scenario: More digits than are stored

- WHEN a quantity of 100,000,000,000,000 is entered on a line that costs nothing, or an amount of
  90,071,992,547,409.93 EUR on an expense, rebillable or not
- THEN it is refused with a message on that field, nothing is stored and no error is logged

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/decimal.test.ts` `packages/core/__tests__/money.test.ts` `packages/core/__tests__/money.typedAmounts.test.ts` `apps/web/components/ui/__tests__/NumberInput.test.tsx` `apps/web/database/__tests__/decimalColumns.test.ts` `apps/web/features/invoices/__tests__/schemas.test.ts` `apps/web/features/invoices/__tests__/invoiceDecimals.integration.test.ts` `apps/web/features/invoices/__tests__/mutations.discounts.integration.test.ts` `apps/web/features/invoices/components/InvoiceForm/__tests__/InvoiceForm.test.tsx` `apps/web/features/api/__tests__/routes.integration.test.ts` `apps/web/features/proposals/__tests__/schemas.test.ts` `apps/web/features/proposals/__tests__/proposalPricing.integration.test.ts` `apps/web/features/proposals/components/ProposalForm/__tests__/ProposalForm.test.tsx` `apps/web/features/creditNotes/__tests__/schemas.test.ts` `apps/web/features/creditNotes/__tests__/creditNotePricing.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/schemas.test.ts` `apps/web/features/recurringInvoices/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/components/RecurringInvoiceForm/__tests__/RecurringInvoiceForm.test.tsx` `apps/web/features/expenses/__tests__/schemas.test.ts` `apps/web/features/expenses/__tests__/mutations.integration.test.ts` `apps/web/features/expenses/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/expenses/components/ExpenseForm/__tests__/ExpenseForm.test.tsx` `apps/web/features/clients/__tests__/schemas.test.ts` `apps/web/features/clients/__tests__/mutations.integration.test.ts` `apps/web/features/clients/components/__tests__/ClientForm.currency.test.tsx` `apps/web/lib/utils/__tests__/amounts.test.ts` `apps/web/features/settings/tax-rates/__tests__/schemas.test.ts` `apps/web/features/settings/tax-rates/__tests__/mutations.integration.test.ts` `apps/web/features/settings/tax-rates/components/TaxRatesSettingsPage/__tests__/TaxRateFormDialog.test.tsx` `apps/web/features/settings/invoicing/__tests__/schemas.test.ts` `apps/web/features/settings/invoicing/__tests__/mutations.integration.test.ts`

### Requirement: Displayed digits follow the table

The formatters of `packages/core` SHALL show an amount with exactly the decimals the table gives its
currency, a unit price with at least those and at most ten, and a quantity or a percentage with at
most six and no trailing zeros. They SHALL NOT use the decimals `Intl` has for a currency. The
exception is the compact format, which SHALL show an amount of 10,000 major units or more, of either
sign, in the compact notation of the locale with at most one decimal.

In the CSV file of a report, amounts and hours SHALL have a point before their decimals whatever the
locale, because they are values to sum. The tax rate of a row is a label, and SHALL read there as it
does on the page, in the number format of the instance's locale.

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
- THEN it reads 501, and the text for an input stays 500.50, which the parser refuses in JPY

#### Scenario: Hours in a report

- WHEN a report whose rows are in JPY or KWD is exported to CSV
- THEN an hour and a half reads 1.50, whatever the currency of the row

#### Scenario: A tax rate in a report

- WHEN an instance whose locale is German exports tax of 9.98 charged at 9.975 % to CSV
- THEN the rate reads 9,975% and the tax 9.98

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/format.test.ts` `packages/core/__tests__/money.test.ts` `apps/web/features/reports/services/__tests__/buildReportCsvRows.test.ts` `apps/web/features/reports/__tests__/queries.integration.test.ts` `apps/web/features/reports/__tests__/mutations.integration.test.ts`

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
`getCurrencyDigits` says how many decimals the currency has. Typed text may have as many as the
currency, and is refused when the stored scale cannot hold it: `parseAmountToCents` takes 1.250 in
KWD and refuses 1.255. `toMajorUnits` goes the other way, and gives `Intl` a decimal string.

When a form names its currency, its schema keeps an amount as the text that was typed and checks it
in that currency (`refineAmounts` in `apps/web/lib/utils/amounts.ts`), and the action converts it
with `requireAmount`. The other forms and the exports name none. `parseAmountToCents`,
`isValidAmount` and `formatCentsForInput` then read and write two decimals and check no range.

`formatCurrency` and `formatCompactCurrency` also show a number that is not an amount, such as the
sum of many credit notes or of much unbilled work beyond the safe range, instead of failing the page
that shows it. The operations and `toMajorUnits` refuse such a number.

A quantity, a unit price or a percentage is decimal text from the control to its column and from the
column to the formatter. Its limits are those of the column, `QUANTITY_DECIMALS` and the constants
beside it in `packages/core/money.ts`. A column pads what it returns with zeros, which
`toPlainDecimal` and the formatters drop. The lines of a recurring schedule are the same text in a
jsonb column with no limits of its own, so `recurringInvoiceBlueprintSchema` checks them again
whenever they are read.

Every page, document, report and CSV file shows quantities and percentages without trailing zeros.
The public API returns a percentage as a number. A data export holds the text of the column as it
is.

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

### D6: Refuse a value that would have to be rounded

PostgreSQL rounds a value with more decimals than its column keeps, and says nothing. The document
would then be priced from a value nobody typed. Rejected: rounding with a warning, which leaves the
user to find out what was stored.

## Known limits

- GAP-8: Every amount is stored in hundredths, so a KWD amount whose third decimal is not zero
  cannot be stored.
