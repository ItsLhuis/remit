# Money

The rules for currencies and amounts: which currencies a record can take, how many decimals each one
has, how an amount is computed without losing a minor unit, and how it is written for a reader, an
input or a file.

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
Enforced by: `packages/core/__tests__/currencies.test.ts` `packages/core/__tests__/format.test.ts` `packages/core/__tests__/money.test.ts` `apps/web/components/ui/__tests__/CurrencySelect.test.tsx` `apps/web/features/clients/__tests__/mutations.integration.test.ts` `apps/web/features/leads/__tests__/mutations.integration.test.ts` `apps/web/features/invoices/__tests__/mutations.currency.integration.test.ts` `apps/web/features/invoices/__tests__/billing.integration.test.ts` `apps/web/features/proposals/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `apps/web/features/expenses/__tests__/mutations.integration.test.ts` `apps/web/features/settings/business/__tests__/mutations.integration.test.ts` `apps/web/features/setup/__tests__/mutations.integration.test.ts` `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/creditNotes/__tests__/mutations.integration.test.ts` `apps/web/features/payments/__tests__/mutations.integration.test.ts`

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

### Requirement: A document is priced exactly and its lines add up to its total

The lines, discounts and tax of an invoice, a proposal and a credit note SHALL be computed by the
core operations from the decimal text of its quantities, prices and percentages.

- The totals of the lines SHALL add up to the total of the document, a late fee charged on an
  invoice aside.
- An invoice raised from a proposal SHALL start with the lines and totals of the proposal.
- A write that prices the lines of a document, or charges or adjusts a late fee on an invoice, SHALL
  be refused when an amount on the document would be outside the safe integer range.

#### Scenario: A document discount that does not divide evenly

- WHEN 25.00 is taken off an invoice or a proposal with lines of 10.00, 10.00 and 100.00
- THEN the lines give up 2.09, 2.08 and 20.83, and each is taxed on what is left of it

#### Scenario: A proposal that is invoiced

- WHEN an accepted proposal in EUR, JPY or KWD is turned into an invoice
- THEN each line, the discount, the tax and the total of the invoice are those of the proposal

#### Scenario: A credit note for exactly what is left

- WHEN 0.29 units at 0.50 are credited on an invoice of 0.15
- THEN the credit note is 0.15 and the invoice is settled

#### Scenario: A document in a currency whose decimals are not two

- WHEN three units at 500 JPY are invoiced, proposed or credited
- THEN the document is 1,500 JPY

#### Scenario: A document too large to hold

- WHEN an invoice, a proposal or a credit note is saved and an amount on the document would be above
  9,007,199,254,740,991 minor units
- THEN it is refused with a message, nothing is stored and no document number is used

#### Scenario: A late fee that makes the total too large to hold

- WHEN a late fee that is charged or adjusted would take the total of its invoice above
  9,007,199,254,740,991 minor units
- THEN the invoice keeps its fee and its total, and the other overdue invoices are still charged

#### Scenario: Live totals while a value is being typed

- WHEN a quantity, price or discount typed in the form of a document cannot be read or is negative
- THEN it counts as zero in the live totals

#### Scenario: Live totals of a document too large to hold

- WHEN what is typed in the form of a document makes the document too large to hold
- THEN every live total reads zero, and the form stays usable

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/services/__tests__/calculateInvoiceTotal.test.ts` `apps/web/features/invoices/__tests__/schemas.test.ts` `apps/web/features/invoices/__tests__/invoicePricing.integration.test.ts` `apps/web/features/invoices/__tests__/lateFees.integration.test.ts` `apps/web/features/invoices/__tests__/lateFeeAdjustment.integration.test.ts` `apps/web/features/invoices/components/InvoiceForm/__tests__/InvoicePricingSection.test.tsx` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `apps/web/features/proposals/services/__tests__/calculateProposalTotal.test.ts` `apps/web/features/proposals/__tests__/schemas.test.ts` `apps/web/features/proposals/__tests__/proposalPricing.integration.test.ts` `apps/web/features/proposals/components/ProposalForm/__tests__/ProposalPricingSection.test.tsx` `apps/web/features/creditNotes/services/__tests__/calculateCreditNoteTotal.test.ts` `apps/web/features/creditNotes/__tests__/schemas.test.ts` `apps/web/features/creditNotes/__tests__/creditNotePricing.integration.test.ts` `apps/web/features/creditNotes/components/CreditNoteForm/__tests__/CreditNotePricingSection.test.tsx`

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

The schema of a form and that of its server action both refuse a code with no minor unit
(`hasCurrencyDigits`). The action then refuses a code a user cannot choose (`isSelectableCurrency`),
unless it is the one it reads from the row it is about to change; it takes nothing the browser says
about that row. Converting a lead creates its client through the client's own action. The public API
and the MCP server write no currency.

`CurrencySelect` offers `listSelectableCurrencies`, with the withdrawn code the edited record holds.
When the instance's default currency is a withdrawn one, the form of a new record shows no currency
as chosen, and saving is refused until the user picks one.

A project copies the currency of its client. An invoice copies that of the proposal, the unbilled
work or the recurring schedule it is raised from, and a credit note and a payment that of their
invoice. None of these writes checks whether the currency can still be chosen.

An amount is an integer. `getAmountDigits` says at which scale it is stored, and every helper that
reads or writes a stored amount in a currency asks it; today it is two decimals in every currency.
`getCurrencyDigits` says how many decimals the currency has. Typed text may have as many as the
currency, and is refused when the stored scale cannot hold it: `parseAmountToCents` takes 1.250 in
KWD and refuses 1.255. `toMajorUnits` goes the other way, and gives `Intl` a decimal string.

`parseAmountToCents`, `isValidAmount` and `formatCentsForInput` read and write two decimals when the
caller names no currency, and no form or export names one. Without a currency they also check no
range, so the refusal of a result too large to hold does not cover them: `parseAmountToCents` reads
90071992547409.93 as 9,007,199,254,740,992, and refuses it in EUR.

`formatCurrency` and `formatCompactCurrency` also show a number that is not an amount, such as the
sum of many credit notes or of much unbilled work beyond the safe range, instead of failing the page
that shows it. The operations and `toMajorUnits` refuse such a number.

Each kind of document has its own calculator, because their rules may come to differ:
`calculateInvoiceTotal.ts`, `calculateProposalTotal.ts` and `calculateCreditNoteTotal.ts`. Each
prices what is stored and the live totals of its form. The invoice one prices every invoice, whether
typed, raised from a proposal, billed from unbilled work or generated from a recurring schedule. A
credit note has no discount of its own, only those of its lines, and is priced in the currency of
its invoice. A line's unit price is stored as an amount and reaches the calculator through
`toMajorUnits`.

A document too large to hold is refused by the action that saves it. A job has no action to answer:
that of a recurring schedule fails and raises no invoice, and the nightly sweep skips the invoice it
cannot add a late fee to and logs it.

The `unbilled-work` capability values time, expenses and the overage of a retainer with the same
operations.

The average on the credit notes page is the mean of the notes in the currency with the largest sum,
rounded once (`summarizeCreditNotes.ts`).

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

### D5: A withdrawn currency stays with what already holds it

A client whose currency is withdrawn, as the lev was, still has a phone number to correct and
invoices to settle. Rejected: refusing every write in it, which would freeze those records;
accepting it on a new record, which would start new business in a currency that has ended.

## Known limits

- GAP-8: Every amount is stored in hundredths, so a KWD amount whose third decimal is not zero
  cannot be stored.
