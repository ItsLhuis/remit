# Unbilled work

What recorded time and rebillable expenses are worth before a client is invoiced, and how they turn
into the lines of an invoice, whether a user bills them or a recurring schedule with a retainer
does.

## Status

draft

## Requirements

### Requirement: Work has one value, wherever it is shown

The value of a time entry and the marked-up amount of an expense SHALL be computed by the core
operations of the `money` capability, from whole seconds and from the decimal text of the markup,
and SHALL be the same in every list, total, report, export and API answer that shows them.

- A total SHALL add up values that are already rounded.
- A value outside the safe integer range SHALL be shown as zero.

#### Scenario: An entry whose value ends in half a cent

- WHEN 2,934 seconds are logged at 95.00 an hour
- THEN the entry is worth 77.43 in the time list, the time report, the dashboard and the API

#### Scenario: A markup that ends in half a cent

- WHEN an expense of 0.90 is rebilled with a markup of 15 %
- THEN it is worth 1.04 in the expense list, its export, the expense report, the dashboard and the
  API

#### Scenario: Two entries whose values end in half a cent

- WHEN a project has two entries worth 77.425 each before rounding
- THEN the time report gives the project 154.86, the sum of what the time list shows

#### Scenario: A value too large to hold

- WHEN an entry or a marked-up expense is worth more than 9,007,199,254,740,991 minor units
- THEN every page, report and export that shows it still opens, with zero in its place

<!-- prettier-ignore -->
Enforced by: `apps/web/features/timeTracking/services/__tests__/timeEntryDuration.test.ts` `apps/web/features/timeTracking/__tests__/queries.integration.test.ts` `apps/web/features/expenses/services/__tests__/expenseRebilling.test.ts` `apps/web/features/expenses/services/__tests__/summarizeExpenses.test.ts` `apps/web/features/expenses/services/__tests__/buildExpenseCsvRows.test.ts` `apps/web/features/expenses/__tests__/queries.integration.test.ts` `apps/web/features/dashboard/services/__tests__/summarizeUnbilledWork.test.ts` `apps/web/features/dashboard/__tests__/queries.integration.test.ts` `apps/web/features/reports/__tests__/queries.integration.test.ts` `apps/web/features/api/__tests__/routes.integration.test.ts`

### Requirement: A billed line multiplies to its total

Time SHALL be billed in hundredths of an hour, and that figure SHALL be both the quantity a line
shows and the one it is priced from.

- The seconds SHALL be added up first and rounded once, for each line and for the overage of a
  retainer, with half a hundredth rounding up.
- Time that rounds to zero SHALL add no line.
- An expense SHALL be billed as one unit at its marked-up amount.
- Work whose amount would be outside the safe integer range SHALL NOT be billed.

#### Scenario: Time that is billed

- WHEN 2,934 seconds at 95.00 an hour are billed as one line
- THEN the line is 0.82 hours at 95.00, which is 77.90

#### Scenario: Time beyond a retainer

- WHEN a schedule with a retainer of no hours, at 85.00 an hour beyond it, raises its invoice after
  twenty minutes of unbilled work
- THEN the invoice has an overage line of 0.33 hours at 85.00, which is 28.05

#### Scenario: Time beyond a retainer that is too short to bill

- WHEN a schedule raises its invoice and its retainer is exceeded by 10 seconds
- THEN the invoice has no overage line, the retainer counts as used up and all of the time as
  invoiced

#### Scenario: Selected time that is too short to bill

- WHEN a user bills an entry of 10 seconds with one of an hour, each on its own line
- THEN only the hour is billed, and the short entry stays unbilled

#### Scenario: Work too large to bill

- WHEN a user bills an entry or an expense whose amount is above 9,007,199,254,740,991 minor units
- THEN it is refused with a message, no invoice is created and the work stays unbilled

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/services/__tests__/billableConversion.test.ts` `apps/web/features/invoices/__tests__/billing.integration.test.ts` `apps/web/features/invoices/__tests__/invoicePricing.integration.test.ts` `apps/web/features/recurringInvoices/services/__tests__/retainerPool.test.ts` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `packages/core/__tests__/datetime.test.ts`

## How it works

`apps/web/features/timeTracking/services/timeEntryDuration.ts` values a time entry at the rate
frozen on it, and `apps/web/features/expenses/services/expenseRebilling.ts` an expense at its
markup. Every reader goes through these two, the dashboard and the reports included.

A user bills work through `apps/web/features/invoices/billing.ts`. It plans the lines with
`services/billableConversion.ts`, which the sheet that previews them also calls.

The retainer of a recurring schedule is a pool of whole hours. The job that raises the invoice
(`apps/web/features/recurringInvoices/jobs.ts`) adds up the seconds of unbilled billable time on the
schedule's project, and `services/retainerPool.ts` works out what is beyond the pool. All of that
time is marked as invoiced, whether or not there is an overage line.

## Decisions

### D1: Value the seconds, bill the hundredths

The value of an entry is what was worked, to the second. An invoice shows a quantity and a price,
and a client who multiplies them has to arrive at the total, so what is billed can differ by a
little from the value shown before. Rejected: pricing a billed line from its seconds, whose total
does not match the quantity it shows; raising short work to a hundredth of an hour, which charges
for time that was not worked.

### D2: Show zero for a value too large to hold

One entry with a mistyped rate would otherwise close the page on which it can be corrected.
Rejected: refusing it as billing does; showing the nearest number, which reads as an exact amount.

## Known limits

- GAP-8: Every amount is kept in hundredths, so work in a currency with no decimals can be worth a
  fraction, such as 77.43 JPY.
