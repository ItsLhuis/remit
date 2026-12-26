# Currency inheritance

What Remit does with an amount that has no currency of its own but takes the one of another record,
when it meets a record in a different currency. It covers the amounts of a project and the work on
it, the hourly rate that work inherits, clients that have no currency, the balance of a client that
is billed in several, and the amounts of the late-fee settings. What a change of one of these
currencies does to the amounts is in `currency-changes`.

## Status

verified

## Requirements

### Requirement: A project keeps its own currency

A project SHALL store a currency of its own. Its budget, its hourly rate, the rates of its tasks and
the value of the time logged on it SHALL be shown, totalled and reported in that currency, whatever
the currency of its client.

- A new project SHALL take the currency of its client, never one named in the request.
- Only a move to another client, or a change of the currency of its client, SHALL change it, as
  `currency-changes` states.

#### Scenario: A new project

- WHEN a project with a budget of 1,500.00 is created for a client in USD
- THEN the project and its budget are in USD

#### Scenario: A new project of a client with no currency

- WHEN the default currency is USD, a project is created for a client with no currency of its own,
  and the default currency then becomes GBP
- THEN the project is in USD

#### Scenario: A project whose client is in another currency

- WHEN a project is in EUR, its client is in USD, and the name of the project is changed
- THEN the project stays in EUR, and its form names EUR beside the budget and the rate

#### Scenario: A project that moves to another client

- WHEN a project in EUR is moved to a client in USD and saved with a budget of 750.00
- THEN the project is in USD and its budget is 750.00

#### Scenario: Work on a project whose client is in another currency

- WHEN time is logged on a project in GBP whose client is in USD
- THEN the time list, the dashboard and the time report value it in GBP

<!-- prettier-ignore -->
Enforced by: `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/projects/components/ProjectForm/__tests__/ProjectForm.test.tsx` `apps/web/features/tasks/__tests__/queries.integration.test.ts` `apps/web/features/timeTracking/__tests__/queries.integration.test.ts` `apps/web/features/dashboard/__tests__/queries.integration.test.ts` `apps/web/features/reports/__tests__/queries.integration.test.ts`

### Requirement: An inherited rate keeps its number

Time SHALL be logged at the first hourly rate that is set, of the entry, its task, its project, the
client and the instance. When the rate of the client or of the instance is in another currency than
the project, the time SHALL take the same number in the currency of the project, not what the rate
is worth.

- A rate of zero is set, so the ones after it SHALL NOT be used.
- Time SHALL be refused, with a message that asks for a rate on the project, when that number has
  more decimals than the currency of the project. A rate that is not the first one set SHALL NOT
  refuse anything.
- Currencies and rates that change while time or a task is saved SHALL be read all before the change
  or all after it. If the project moves to another client in that moment, the save SHALL be refused
  with a message to try again.

#### Scenario: A client in another currency

- WHEN the rate of a client is 50.00 in EUR, and time is logged on its project in JPY, which has no
  rate of its own
- THEN the time is logged at 50 JPY an hour

#### Scenario: A rate the currency of the project cannot hold

- WHEN the rate of a client is 49.50 in EUR, and time is logged on its project in JPY, which has no
  rate of its own
- THEN it is refused with a message that asks for a rate on the project, and no time is stored

#### Scenario: A client who is not charged

- WHEN the rate of a client is 0, the rate of the instance is 50.00, and time is logged on a project
  of that client with no rate of its own
- THEN the time is logged at 0 an hour

#### Scenario: A rate that changes while a timer is started

- WHEN a timer is started on a project in EUR with no rate of its own, while one save changes its
  client from 50.00 EUR an hour to 60.00 USD
- THEN the timer runs at 50.00 or at 60.00 EUR an hour, whichever the client had when the timer read
  it

#### Scenario: A currency that changes while a task is saved

- WHEN a task is saved at 12.34 while the currency of its project changes from EUR to JPY
- THEN the rate is 12.34 EUR if the task was saved first, and otherwise it is refused with a message
  that JPY takes no decimals

<!-- prettier-ignore -->
Enforced by: `apps/web/features/timeTracking/services/__tests__/resolveHourlyRate.test.ts` `apps/web/features/timeTracking/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/timeTracking/__tests__/mutations.concurrency.integration.test.ts` `apps/web/features/tasks/__tests__/mutations.concurrency.integration.test.ts`

### Requirement: A client with no currency is in the default currency

A client that has no currency of its own SHALL be in the default currency of the instance in the
client list, with its currency filter and its sort, on its page, in its form and for a new project.

- Saving its form SHALL store the currency the form shows, and the client then keeps that one.
- When the default currency is a withdrawn one, the form SHALL show no currency as chosen, and
  saving SHALL be refused with a message until the user picks one.

#### Scenario: Saving a client that follows the default currency

- WHEN the default currency is USD and the phone number of a client with no currency is changed
- THEN the number is saved and the client is in USD

#### Scenario: Filtering the list by the default currency

- WHEN the default currency is USD and the client list is filtered by USD
- THEN it shows the clients in USD and those with no currency of their own

#### Scenario: A default currency that was withdrawn

- WHEN the default currency is BGN and the phone number of a client with no currency is changed
- THEN the form shows no currency, saving is refused with a message that BGN is not available, and
  the client is unchanged
- AND once EUR is picked, the number is saved and the client is in EUR

<!-- prettier-ignore -->
Enforced by: `apps/web/features/clients/__tests__/queries.integration.test.ts` `apps/web/features/clients/__tests__/mutations.integration.test.ts` `apps/web/features/clients/components/__tests__/ClientForm.currency.test.tsx`

### Requirement: The balance of a client is in the currency of the client

The balance of a client SHALL be what it owes on its invoices in its own currency, or in the default
currency when it has none. The client list, with its filter and its sort, the page of the client and
the public API, whose description SHALL say so, SHALL show that balance.

- An invoice in another currency SHALL NOT be in the balance, nor in the amounts billed each month
  on the page of the client. The number of invoices beside those amounts SHALL count it.
- A client that owes anything, in any currency, SHALL read as owing, and the filter for clients that
  owe SHALL find it.
- The summary above the list SHALL total what clients owe in each currency, and SHALL count a client
  that owes in several once.
- A balance too large to be an amount SHALL be shown as the nearest number, and the public API SHALL
  answer with an error in its place.

#### Scenario: A client that owes in two currencies

- WHEN a client in JPY owes 300 JPY on one invoice and 500.00 EUR on another
- THEN its balance is 300 JPY and it reads as owing, and the summary counts one client that owes and
  lists 500.00 EUR and 300 JPY

#### Scenario: A client that owes only in another currency

- WHEN a client in JPY owes 500.00 EUR and nothing else
- THEN its balance is 0 JPY and it reads as owing

#### Scenario: A client that owes more than an amount can be

- WHEN a client owes two invoices of 90,071,992,547,409.91 EUR
- THEN the list and its page show 180,143,985,094,819.82 EUR, and `GET /api/v1/clients` answers with
  an error

<!-- prettier-ignore -->
Enforced by: `apps/web/features/clients/__tests__/queries.integration.test.ts` `apps/web/features/clients/services/__tests__/summarizeClients.test.ts` `apps/web/features/clients/services/__tests__/buildClientBillingTrend.test.ts` `apps/web/features/api/__tests__/routes.integration.test.ts` `apps/web/features/api/__tests__/openapi.integration.test.ts`

### Requirement: A late fee is never charged from an amount in another currency

The fixed late fee and the cap of a percentage late fee are in the default currency of the instance,
and SHALL be used only on invoices in that currency.

- A fixed fee, and a percentage fee with a cap, SHALL NOT be charged on an invoice in another
  currency. A fee SHALL NOT be charged without its cap instead.
- A percentage fee with no cap SHALL be charged in every currency.
- The nightly sweep SHALL leave an invoice it skips for this reason unchanged, and SHALL log which
  invoices it skipped and why.

#### Scenario: A fixed fee

- WHEN the default currency is EUR, the late fee is 40.00, and an invoice in EUR and one in USD are
  overdue
- THEN the one in EUR is charged 40.00, and the one in USD is not charged and is logged with the
  reason `fixed_fee_other_currency`

#### Scenario: A fixed fee in a currency with no decimals

- WHEN the default currency is JPY, the late fee is 4000, and an invoice in JPY is overdue
- THEN it is charged 4,000 JPY, and its page shows that fee and the same amount as the policy

#### Scenario: A percentage with a cap

- WHEN the default currency is EUR, the late fee is 5 % and at most 25.00, and 1,000.00 is overdue
  on an invoice in EUR and on one in USD
- THEN the one in EUR is charged 25.00, and the one in USD is not charged and is logged with the
  reason `capped_fee_other_currency`

#### Scenario: A percentage with no cap

- WHEN the late fee is 5 % with no cap, and 1,000.00 is overdue on an invoice in EUR and on one in
  USD
- THEN each is charged 50.00 in its own currency

#### Scenario: An invoice in another currency that owes no fee yet

- WHEN an invoice in USD is inside the grace period of a fixed fee in EUR
- THEN it is not charged, because of the grace period, and nothing is logged

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/services/__tests__/lateFee.test.ts` `apps/web/features/invoices/__tests__/lateFees.integration.test.ts` `apps/web/features/invoices/components/InvoiceDetailPage/__tests__/InvoiceLateFeeCard.test.tsx`

## How it works

`createProject` (`apps/web/features/projects/mutations.ts`) copies the currency of the client, which
is the default currency for a client that has none. `projects.currency` is required and has no
default, so nothing that reads it falls back to the client or to the settings. An expense has its
own currency, with or without a project.

A time entry stores the rate it was logged at, so a later change of a rate leaves logged time as it
was until somebody edits the entry. An edit works the rate out again, from the rates of that moment.
`resolveHourlyRate` (`apps/web/features/timeTracking/services/`) picks that rate and rescales it.
Starting a timer, and creating or editing a time entry or a task, first calls `lockProject`
(`apps/web/database/projectLock.ts`). It holds the settings, the client and the project, in that
order, until the write commits, and a change to any of them waits.

The form of a client gets two currencies (`ClientFormData`): the one it shows, and the one the row
holds, which is null for a client that follows the default.

`getClientOutstandingSubquery` (`apps/web/features/clients/queryFragments.ts`) gives what each
client owes in each currency it is billed in. The list, the page of the client and the public API
take the row in the client's currency, and the summary takes them all.

`apps/web/features/invoices/lateFees.ts` charges late fees as part of the nightly
`invoice.overdue.sweep` job. Each run reads the policy and the default currency from the settings.
It then locks one invoice at a time, and `assessLateFee` (`services/lateFee.ts`) decides on what the
invoice holds at that moment. It checks the currency last, so an invoice that has another reason for
owing no fee is not reported.

A skipped invoice stays unassessed, so every run looks at it again. If it is still unpaid, it is
charged by the first run after the cap is removed or the default currency becomes its own.

The owner can adjust only a fee that was charged.

A fee that would make the total of its invoice too large to hold, and an invoice with an amount that
cannot be read, are in the `document-pricing` capability.

## Decisions

### D1: Skip the fee when its amount is in another currency

Remit has no exchange rates, and a late fee is money asked of a client, so no fee is better than a
wrong one. Rejected: charging the same number in the currency of the invoice, which turns 40.00 EUR
into 40 JPY; charging a percentage without its cap, which can ask for more than the owner allows.

### D2: Ask for a currency when the default is withdrawn

A withdrawn code stays on the records that hold it, and a client that follows the default holds
none. Rejected: accepting the withdrawn default, which puts it on one more record; saving the rest
and leaving the client with no currency, when saving the form stores what it shows.

### D3: A rate from another currency is used, not skipped

Unlike a late fee (D1), a rate is a number the owner chose to charge, and the time list shows it in
the currency of the project. Rejected: skipping the rate, which logs time at zero whenever a client
and a project differ in currency; converting it by worth, for which Remit has no exchange rates.

### D4: The balance of a client has one currency

A client has one row in the list, with room for one amount. What it owes in another currency is in
the summary and on the invoices, and the client still reads as owing. Rejected: adding up every
invoice, which shows 500.00 EUR as part of an amount in yen; converting them, for which Remit has no
exchange rates; one balance per currency on the row, which needs a design of its own.

### D5: Saving a client stores the currency its form shows

The form shows the default currency for a client that has none, and what is saved is what the user
saw. A client that followed the default then stops following it. Rejected: leaving the client with
no currency when the one shown is saved as it is, because the currency the user saved, and the rate
typed in it, would still change with the default.

## Known limits

- GAP-151: the export of one client gives its default rate with an empty currency.
- GAP-157: the page of a client billed only in other currencies says that it has no activity.
- GAP-162: `client.currency` prints nothing on a document for a client with no currency.
- GAP-166: editing any field of a time entry works out its rate again.
- GAP-176: one balance beyond the safe integer range fails the client endpoints of the public API.
