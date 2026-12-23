# Money

The rules `packages/core` holds for amounts: how many decimals a currency has, how an amount is
computed without losing a minor unit, and how it is written for a reader, an input or a file.

## Status

draft

## Requirements

### Requirement: The decimals of a currency come from the ISO 4217 table

The helpers of `packages/core` that are given a currency SHALL take its number of decimals from one
ISO 4217 table that keeps withdrawn currencies, and SHALL refuse to show or parse an amount when the
code is unknown or has no minor unit.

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
Enforced by: `packages/core/__tests__/currencies.test.ts` `packages/core/__tests__/format.test.ts` `packages/core/__tests__/money.test.ts`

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

### Requirement: Displayed digits follow the table

The formatters of `packages/core` SHALL show an amount with exactly the decimals the table gives its
currency, a unit price with at least those and at most ten, and a quantity or a percentage with at
most six and no trailing zeros. They SHALL NOT use the decimals `Intl` has for a currency. The
exception is the compact format, which SHALL show an amount of 10,000 major units or more, of either
sign, in the compact notation of the locale with at most one decimal.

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

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/format.test.ts` `packages/core/__tests__/money.test.ts` `apps/web/features/reports/services/__tests__/buildReportCsvRows.test.ts`

## How it works

`packages/core/currencies.ts` holds the table, `packages/core/decimal.ts` the exact decimals,
`packages/core/money.ts` the operations on amounts and `packages/core/format.ts` the formatters.

An amount is an integer. `getAmountDigits` says at which scale it is stored, and every helper that
reads or writes a stored amount in a currency asks it; today it is two decimals in every currency.
`getCurrencyDigits` says how many decimals the currency has. Typed text may have as many as the
currency, and is refused when the stored scale cannot hold it: `parseAmountToCents` takes 1.250 in
KWD and refuses 1.255. `toMajorUnits` goes the other way, and gives `Intl` a decimal string.

`parseAmountToCents`, `isValidAmount` and `formatCentsForInput` read and write two decimals when the
caller names no currency, and no form or export names one. Without a currency they also check no
range, so the refusal of a result too large to hold does not cover them: `parseAmountToCents` reads
90071992547409.93 as 9,007,199,254,740,992, and refuses it in EUR.

`formatCurrency` and `formatCompactCurrency` also show a number that is not an amount, such as a
form's live total beyond the safe range, instead of failing the page that renders it. The operations
and `toMajorUnits` refuse such a number.

The tax-rate list shows percentages through `formatPercentage`. Documents print the quantity and the
percentages of a line as the database returns them, and print unit prices as amounts.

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

## Known limits

- GAP-8: Every amount is stored in hundredths, so a KWD amount whose third decimal is not zero
  cannot be stored. Document totals, late fees, time, expenses and retainers do not use the core
  operations and round from floats.
