# Unbilled work

What recorded time and rebillable expenses are worth before a client is invoiced, and how they turn
into the lines of an invoice, whether a user bills them or a recurring schedule with a retainer
does.

## Status

verified

## Requirements

### Requirement: Work has one value, wherever it is shown

The value of a time entry and the marked-up amount of an expense SHALL be computed by the core
operations of the `money` capability, from whole seconds and from the decimal text of the markup,
and SHALL be the same in every list, total, report, export and API answer that shows them. A total
SHALL add up values that are already rounded.

#### Scenario: An entry whose value ends in half a cent

- WHEN 2,934 seconds are logged at 95.00 an hour
- THEN the entry is worth 77.43 in the time list, the time report, the dashboard and the API

#### Scenario: An entry in a currency with no decimals

- WHEN 2,934 seconds are logged at 95 JPY an hour
- THEN the entry is worth 77 JPY

#### Scenario: A markup that ends in half a cent

- WHEN an expense of 0.90 is rebilled with a markup of 15 %
- THEN it is worth 1.04 in the expense list, its export, the expense report, the dashboard and the
  API

#### Scenario: Two entries whose values end in half a cent

- WHEN a project has two entries worth 77.425 each before rounding
- THEN the time report gives the project 154.86, the sum of what the time list shows

<!-- prettier-ignore -->
Enforced by: `apps/web/features/timeTracking/services/__tests__/timeEntryDuration.test.ts` `apps/web/features/timeTracking/__tests__/queries.integration.test.ts` `apps/web/features/expenses/services/__tests__/expenseRebilling.test.ts` `apps/web/features/expenses/services/__tests__/summarizeExpenses.test.ts` `apps/web/features/expenses/services/__tests__/buildExpenseCsvRows.test.ts` `apps/web/features/expenses/__tests__/queries.integration.test.ts` `apps/web/features/dashboard/services/__tests__/summarizeUnbilledWork.test.ts` `apps/web/features/dashboard/__tests__/queries.integration.test.ts` `apps/web/features/reports/__tests__/queries.integration.test.ts` `apps/web/features/api/__tests__/routes.integration.test.ts`

### Requirement: Work too large to value is refused when it is saved

Saving a time entry, billable or not, or an expense, rebillable or not, SHALL be refused with a
message when its value would be outside the safe integer range, and SHALL then change nothing.

- Starting a timer SHALL be refused when a year of work at its rate would be outside that range.
- A timer that is refused when it is stopped SHALL keep running, and the message SHALL say how an
  owner deletes it and that the time is then logged by hand, at a lower rate or in parts.

#### Scenario: An entry too large to value

- WHEN an hour and a second are logged at 90,071,992,547,409.91 an hour
- THEN it is refused and no entry is stored

#### Scenario: An expense too large to rebill

- WHEN an expense of 81,883,629,588,554.47 is saved with a markup of 10 %
- THEN it is refused and no expense is stored

#### Scenario: An edit that makes work too large to value

- WHEN an entry or an expense is edited and its value would be too large
- THEN the edit is refused and the entry or expense stays as it was

#### Scenario: The largest value there is

- WHEN an entry or a rebilled expense is worth exactly 9,007,199,254,740,991 minor units
- THEN it is saved, and every page, report, export and API answer that shows it has that amount

#### Scenario: A mistyped rate on a timer

- WHEN a timer is started at 10,282,190,930.07 an hour
- THEN it is refused and no timer runs

#### Scenario: A timer that ran for longer than a year

- WHEN a timer started at 10,282,190,930.06 an hour is stopped after 365 days and an hour
- THEN it is refused with that message and keeps running, until an owner deletes it

<!-- prettier-ignore -->
Enforced by: `apps/web/features/timeTracking/__tests__/mutations.integration.test.ts` `apps/web/features/timeTracking/__tests__/queries.integration.test.ts` `apps/web/features/timeTracking/services/__tests__/timeEntryDuration.test.ts` `apps/web/features/expenses/__tests__/mutations.integration.test.ts` `apps/web/features/expenses/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/expenses/__tests__/queries.integration.test.ts` `apps/web/features/expenses/services/__tests__/expenseRebilling.test.ts` `apps/web/features/expenses/services/__tests__/buildExpenseCsvRows.test.ts` `apps/web/features/dashboard/__tests__/queries.integration.test.ts` `apps/web/features/reports/__tests__/queries.integration.test.ts` `apps/web/features/api/__tests__/routes.integration.test.ts`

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

- WHEN a user bills entries or expenses that each fit, and their line or their invoice would be
  above 9,007,199,254,740,991 minor units
- THEN it is refused with a message, no invoice is created and the work stays unbilled
- AND the sheet that previews the lines shows a line that large as zero

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/services/__tests__/billableConversion.test.ts` `apps/web/features/invoices/__tests__/billing.integration.test.ts` `apps/web/features/invoices/__tests__/invoicePricing.integration.test.ts` `apps/web/features/invoices/components/BillableWorkSheet/__tests__/BillableWorkSheet.test.tsx` `apps/web/features/recurringInvoices/services/__tests__/retainerPool.test.ts` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `packages/core/__tests__/datetime.test.ts`

### Requirement: Invoiced time does not change

A time entry that is on an invoice SHALL NOT be edited or deleted, and an invoice SHALL be raised
for the time as it is stored at that moment.

- An edit or a delete that meets an invoice being raised SHALL be refused when the invoice comes
  first. When the edit or the delete comes first, the invoice SHALL have the edited time, or none.
- When another invoice took part of a selection while a user was billing it, or the selection moved
  to another client, nothing of the selection SHALL be billed.
- A timer that is still running SHALL NOT be marked as invoiced.

#### Scenario: An edit that comes second

- WHEN an entry of one hour is changed to two while an invoice for it is being raised
- THEN the edit is refused with a message that the entry was invoiced, and the entry and the invoice
  keep one hour

#### Scenario: An edit that comes first

- WHEN an invoice is raised for an entry of one hour while an edit to two hours is being saved
- THEN the invoice has two hours

#### Scenario: A project that moves while its time is billed

- WHEN a project moves to another client while a user bills its time
- THEN it is refused with a message to try again, no invoice is raised and the time stays unbilled

#### Scenario: A timer that runs while a schedule raises its invoice

- WHEN a schedule with a retainer raises its invoice while a timer runs on its project
- THEN the timer keeps running, and its time counts for the next invoice

<!-- prettier-ignore -->
Enforced by: `apps/web/features/timeTracking/__tests__/mutations.billing.integration.test.ts` `apps/web/features/timeTracking/__tests__/mutations.integration.test.ts` `apps/web/features/invoices/__tests__/billing.integration.test.ts`

## How it works

`apps/web/features/timeTracking/services/timeEntryDuration.ts` values a time entry at the rate
frozen on it, and `apps/web/features/expenses/services/expenseRebilling.ts` an expense at its
markup. Every reader goes through these two, the dashboard and the reports included. The
`mutations.ts` of each feature calls them too, before it stores anything, so no reader meets a value
it cannot show.

A total of values that each fit can still pass the safe integer range. It is not refused: the page,
report or export shows it, and its last digits can be wrong.

A user bills work through `apps/web/features/invoices/billing.ts`. It plans the lines with
`services/billableConversion.ts`, which the sheet that previews them also calls. It locks the
entries before it prices them, as the job of a recurring schedule does, and both first take the
locks that a time entry write holds (`lockForBilling` in `invoiceWrites.ts`).

The retainer of a recurring schedule is a pool of whole hours. The job that raises the invoice
(`apps/web/features/recurringInvoices/jobs.ts`) adds up the seconds of unbilled billable time on the
schedule's project, and `services/retainerPool.ts` works out what is beyond the pool. All of that
time is marked as invoiced, whether or not there is an overage line. A timer that is still running
is left for the next invoice.

## Decisions

### D1: Value the seconds, bill the hundredths

The value of an entry is what was worked, to the second. An invoice shows a quantity and a price,
and a client who multiplies them has to arrive at the total, so what is billed can differ by a
little from the value shown before. Rejected: pricing a billed line from its seconds, whose total
does not match the quantity it shows; raising short work to a hundredth of an hour, which charges
for time that was not worked.

### D2: Refuse at save a value too large to show

Every reader values the work again, so one stored entry with a mistyped rate would fail each page it
is on, the one where it can be corrected included. Rejected: showing it as zero, or as the nearest
number, which are wrong amounts that look right.

### D3: Check the rate of a timer against a year of work

A timer has no duration when it starts, and a refusal when it stops comes after the work is done.
Rejected: checking only when it stops; checking the 68 years an entry can hold, which would refuse a
real rate in a currency of low value.

## Known limits

- GAP-152: an expense edited or deleted while it is billed can differ from its invoice line.
- GAP-153: work whose line is edited out of a draft invoice stays marked as invoiced.
- GAP-154: billing can add a line to an invoice that is sent at that moment.
- GAP-155: the form accepts a retainer of 1.5 hours, and saving it fails.
- GAP-179: a timer that ran for more than a year can be refused when it is stopped.
