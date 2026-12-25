# Currency inheritance

What Remit does with an amount that has no currency of its own but takes the one of another record,
when it meets a record in a different currency. It covers the amounts of a project and the work on
it, the hourly rate that work inherits, clients that have no currency, and the amounts of the
late-fee settings.

## Status

draft

## Requirements

### Requirement: A project keeps its own currency

A project SHALL store a currency of its own. Its budget, its hourly rate, the rates of its tasks and
the value of the time logged on it SHALL be shown, totalled and reported in that currency, whatever
the currency of its client.

- A new project SHALL take the currency of its client, never one named in the request.
- Only a move to another client, or a change of the currency of its client, SHALL change it. The
  project then takes the currency of that client, unless time was logged on it.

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

### Requirement: Changing a currency keeps the number that was typed

When a client changes to another currency, its projects with no logged time SHALL take that
currency. Their budgets, their hourly rates and the rates of their tasks SHALL keep the number that
was typed, not what it is worth. So SHALL the rates of the tasks of a project that moves to a client
in another currency.

- Projects and tasks in the trash SHALL change with the others, each project from its own currency.
- When the new currency cannot hold one of these numbers, nothing SHALL change. The message SHALL
  name the project or the task, and say to restore it first when it is in the trash.
- The client, and each project and task whose stored values change, SHALL have an audit entry, saved
  with the change or not at all.
- The documents of the client SHALL stay as they are.
- A project that is created for the client, or moved to it, at that moment SHALL be in the new
  currency too.

#### Scenario: A client that changes currency

- WHEN a client changes from EUR to JPY, and has a project with a budget of 1,500.00 and a rate of
  50.00, a task at 45.00 and no logged time
- THEN the project is in JPY with a budget of 1500 and a rate of 50, and the task is at 45

#### Scenario: A number the new currency cannot hold

- WHEN a client changes from EUR to JPY, and the budget of one of its projects is 49.50
- THEN it is refused with a message that names the project, and the client, its other projects and
  their tasks stay in EUR

#### Scenario: A client that followed the default currency

- WHEN the default currency is EUR and EUR is saved on a client that had no currency
- THEN none of its projects changes, whatever currency they are in

<!-- prettier-ignore -->
Enforced by: `apps/web/features/projects/services/__tests__/planCurrencyMoves.test.ts` `apps/web/features/clients/__tests__/mutations.currency.integration.test.ts` `apps/web/features/projects/__tests__/mutations.currency.integration.test.ts`

### Requirement: Logged time fixes the currency of its project

A project with any time entry, billed or not and in the trash or not, SHALL keep its currency and
its amounts when its client changes currency, and SHALL NOT move to a client in another one. The
move SHALL be refused with a message that names both currencies.

- A timer started while the currency changes SHALL run at the old rate, and the project keep its
  currency, or at the rate in the new currency, whichever was first.
- An edit that is saved while its project moves to another client SHALL be refused with a message to
  try again.

#### Scenario: A move with time in the trash

- WHEN the only time entry of a project in EUR is in the trash, and the project is moved to a client
  in JPY
- THEN it is refused, and the project stays with its client and in EUR

#### Scenario: A move to a client in the same currency

- WHEN a project in EUR with logged time is moved to another client in EUR
- THEN it moves, and its time and the rates of its tasks stay as they are

<!-- prettier-ignore -->
Enforced by: `apps/web/features/projects/services/__tests__/planCurrencyMoves.test.ts` `apps/web/features/clients/__tests__/mutations.currency.integration.test.ts` `apps/web/features/projects/__tests__/mutations.currency.integration.test.ts`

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
Enforced by: `apps/web/features/invoices/services/__tests__/lateFee.test.ts` `apps/web/features/invoices/__tests__/lateFees.integration.test.ts`

## How it works

`createProject` (`apps/web/features/projects/mutations.ts`) copies the currency of the client, which
is the default currency for a client that has none. `projects.currency` is required and has no
default, so nothing that reads it falls back to the client or to the settings. An expense has its
own currency, with or without a project.

In `updateProject` the budget and the rate are those of the form, as `amount-input` states, and in
`updateClient` so is the client's own rate. `currencyMoves.ts`, beside `createProject`, rescales the
other amounts in the same transaction, once `services/planCurrencyMoves.ts` has found that all of
them convert. `project.updated` is emitted for each project that changed, after the commit.

A time entry stores the rate it was logged at, so a later change of a rate leaves logged time as it
was until somebody edits the entry. An edit works the rate out again, from the rates of that moment.
`resolveHourlyRate` (`apps/web/features/timeTracking/services/`) picks that rate and rescales it.
Starting a timer, and creating or editing a time entry or a task, first calls `lockProject`
(`apps/web/database/projectLock.ts`). It holds the settings, the client and the project, in that
order, until the write commits, and a change to any of them waits. The change takes the locks of the
same file in the same order, and looks for logged time only once it holds the project.

The form of a client gets two currencies (`ClientFormData`): the one it shows, and the one the row
holds, which is null for a client that follows the default.

`apps/web/features/invoices/lateFees.ts` charges late fees as part of the nightly
`invoice.overdue.sweep` job. Each run reads the policy and the default currency from the settings,
and `assessLateFee` (`services/lateFee.ts`) decides on each invoice. It checks the currency last, so
an invoice that has another reason for owing no fee is not reported.

A skipped invoice stays unassessed, so every run looks at it again. If it is still unpaid, it is
charged by the first run after the cap is removed or the default currency becomes its own.

The owner can adjust only a fee that was charged.

A fee that would make the total of its invoice too large to hold is refused by the
`document-pricing` capability.

## Decisions

### D1: Skip the fee when its amount is in another currency

Remit has no exchange rates, and a late fee is money asked of a client, so no fee is better than a
wrong one. Rejected: charging the same number in the currency of the invoice, which turns 40.00 EUR
into 40 JPY; charging a percentage without its cap, which can ask for more than the owner allows.

### D2: A project follows its client until time is logged on it

Logged time was agreed in one currency and can be on an invoice, while a budget or a rate that
nobody has worked at is still a number to correct. Rejected: taking the client's currency on every
save, which turns 50.00 EUR an hour into 50.00 USD when somebody corrects the name of the project;
never following it, which leaves the projects of a client that was entered in the wrong currency in
that one; moving the projects that convert and leaving the others, which nobody would notice.

### D3: Ask for a currency when the default is withdrawn

A withdrawn code stays on the records that hold it, and a client that follows the default holds
none. Rejected: accepting the withdrawn default, which puts it on one more record; saving the rest
and leaving the client with no currency, when saving the form stores what it shows.

### D4: A rate from another currency is used, not skipped

Unlike a late fee (D1), a rate is a number the owner chose to charge, and the time list shows it in
the currency of the project. Rejected: skipping the rate, which logs time at zero whenever a client
and a project differ in currency; converting it by worth, for which Remit has no exchange rates.

## Known limits

- GAP-8: Every amount is stored in hundredths, so a rate of 49.50 EUR is taken as 49.50 JPY on a
  project in JPY instead of being refused, and a client whose project has a budget of 49.50 EUR can
  change to JPY.
