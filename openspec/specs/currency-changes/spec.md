# Currency changes

What happens to the amounts that were typed when a client, a project or the instance changes to
another currency, which projects cannot move to another client, and how logged time fixes the
currency of a project. The `currency-inheritance` capability says which currency an amount without
its own is in.

## Status

verified

## Requirements

### Requirement: Changing a currency keeps the number that was typed

When the currency of an amount changes because that of another record did, the amount SHALL keep the
number that was typed, not what it is worth.

- When a client changes to another currency, its projects with no logged time SHALL take that
  currency. Their budgets, their hourly rates and the rates of their tasks SHALL keep their numbers.
- When a project moves to a client in another currency, the rates of its tasks SHALL keep theirs.
- When the default currency changes, the default hourly rate, the late fee, the maximum late fee and
  the hourly rate of every client with no currency of its own SHALL keep theirs. Clients with a
  currency of their own, and every project, SHALL stay as they are.
- Clients, projects and tasks in the trash SHALL change with the others, each project from its own
  currency.
- The documents of a client SHALL stay as they are.

#### Scenario: A client that changes currency

- WHEN a client changes from EUR to JPY, and has a project with a budget of 1,500.00 and a rate of
  50.00, a task at 45.00 and no logged time
- THEN the project is in JPY with a budget of 1500 and a rate of 50, and the task is at 45

#### Scenario: A client that followed the default currency

- WHEN the default currency is EUR and EUR is saved on a client that had no currency
- THEN none of its projects changes, whatever currency they are in

#### Scenario: Another default currency

- WHEN the default currency changes from EUR to JPY, the default hourly rate is 50.00, the late fee
  is 40.00, and a client with no currency of its own has a rate of 60.00 and a project in EUR
- THEN the default hourly rate is 50, the late fee is 40 and the rate of the client is 60, all in
  JPY, and the project stays in EUR with its budget and its rate

<!-- prettier-ignore -->
Enforced by: `apps/web/features/projects/services/__tests__/planCurrencyMoves.test.ts` `apps/web/features/clients/__tests__/mutations.currency.integration.test.ts` `apps/web/features/projects/__tests__/mutations.currency.integration.test.ts` `apps/web/features/setup/services/__tests__/planDefaultCurrencyChange.test.ts` `apps/web/features/settings/business/__tests__/mutations.currency.integration.test.ts` `apps/web/features/setup/__tests__/mutations.integration.test.ts`

### Requirement: A currency changes with all of its amounts or not at all

When the new currency cannot hold one of the numbers it would take, nothing SHALL change. The
message SHALL name the project, the task, the client or the setting that holds the number, and say
to restore the record first when it is in the trash.

- Every client, project and task whose stored values change SHALL have an audit entry. A change of
  the default currency SHALL have one too, with both currencies and the number of client rates in
  it. The entries SHALL be saved with the change or not at all.
- A project that is created for a client, or moved to it, while the currency of that client changes
  SHALL be in the new currency.
- A project that is created while the default currency changes SHALL be in the old one or in the new
  one, and keep it.
- An amount of the invoicing settings that is saved while the default currency changes SHALL be read
  in the new currency, or be read in the old one and change with the others.

#### Scenario: A budget the new currency cannot hold

- WHEN a client changes from EUR to JPY, and the budget of one of its projects is 49.50
- THEN it is refused with a message that names the project, and the client, its other projects and
  their tasks stay in EUR

#### Scenario: A rate the new default currency cannot hold

- WHEN the default currency changes from EUR to JPY, and the rate of a client in the trash that has
  no currency of its own is 49.50
- THEN it is refused with a message that names the client and says to restore it, and the settings
  and the other clients stay as they were

#### Scenario: Invoicing settings saved during the change

- WHEN a default hourly rate of 85.00 is saved while the default currency changes from EUR to JPY
- THEN the rate is 85 JPY if it was saved first, and otherwise it is refused with a message that JPY
  takes no decimals

<!-- prettier-ignore -->
Enforced by: `apps/web/features/clients/__tests__/mutations.currency.integration.test.ts` `apps/web/features/projects/__tests__/mutations.currency.integration.test.ts` `apps/web/features/settings/business/__tests__/mutations.currency.integration.test.ts` `apps/web/features/settings/invoicing/__tests__/mutations.concurrency.integration.test.ts`

### Requirement: A project with documents or expenses stays with its client

A project that an invoice, an expense, a contract, a recurring schedule or a proposal names, in the
trash or not, SHALL NOT move to another client, whatever the two currencies. The move SHALL be
refused with a message that names these kinds of record, and no currency. Any other project SHALL be
free to move to a client in the same currency, and to one in another currency as the other
requirements here state.

#### Scenario: A move with a contract in the trash

- WHEN the only record that names a project in EUR is a contract in the trash, and the project is
  moved to another client in EUR
- THEN it is refused, and the project stays with its client

<!-- prettier-ignore -->
Enforced by: `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/projects/__tests__/mutations.currency.integration.test.ts`

### Requirement: Logged time fixes the currency of its project

A project with any time entry, billed or not and in the trash or not, SHALL keep its currency and
its amounts when its client changes currency, and SHALL NOT move to a client in another one. Unless
a document or an expense already keeps it where it is, the move SHALL be refused with a message that
names both currencies.

- A timer started while the currency changes SHALL run at the old rate, and the project keep its
  currency, or at the rate in the new currency, whichever was first.
- An edit that is saved while its project moves to another client SHALL be refused with a message to
  try again.

#### Scenario: A move with time in the trash

- WHEN the only time entry of a project in EUR is in the trash, and the project is moved to a client
  in JPY
- THEN it is refused, and the project stays with its client and in EUR

#### Scenario: A move to a client in the same currency

- WHEN a project in EUR with logged time, and no document or expense, is moved to another client in
  EUR
- THEN it moves, and its time and the rates of its tasks stay as they are

<!-- prettier-ignore -->
Enforced by: `apps/web/features/projects/services/__tests__/planCurrencyMoves.test.ts` `apps/web/features/clients/__tests__/mutations.currency.integration.test.ts` `apps/web/features/projects/__tests__/mutations.currency.integration.test.ts`

## How it works

In `updateProject` (`apps/web/features/projects/mutations.ts`) the budget and the rate are those of
the form, as `amount-input` states, and in `updateClient` so is the client's own rate.
`currencyMoves.ts`, beside `updateProject`, rescales the other amounts in the same transaction, once
`services/planCurrencyMoves.ts` has found that all of them convert.

The setup and the regional defaults of the business settings store the default currency through
`saveSettingsWithCurrency` (`apps/web/features/setup/defaultCurrency.ts`), which rescales the
settings and the clients that follow them once `services/planDefaultCurrencyChange.ts` has found the
same. Only the owner can save either form.

An invoice, an expense, a contract, a recurring schedule and a proposal each store the client beside
the project, and a foreign key keeps the two in agreement
(`apps/web/drizzle/migrations/0002_document_parent_agreement.sql`). `updateProject` therefore looks
for them first, and at the currencies only when there are none.

`project.updated` and `client.updated` are emitted after the commit, for each project that moved and
each client whose stored rate changed.

Every change takes the locks that `apps/web/database/projectLock.ts` states, in the order settings,
client, project, task, and looks for logged time only once it holds the project. A write that reads
one of these currencies holds the same rows until it commits, so each waits for the other. So does
`saveInvoicingSettings`, which holds the settings before it reads an amount.

The late-fee sweep (`apps/web/features/invoices/lateFees.ts`) is the exception: it reads the default
currency without a lock. It reads the fee in the same statement, and charges a fixed fee or a capped
one only on invoices in that currency, so a change in between cannot turn 40.00 EUR into 40.00 JPY.

## Decisions

### D1: A project follows its client until time is logged on it

Logged time was agreed in one currency and can be on an invoice, while a budget or a rate that
nobody has worked at is still a number to correct. Rejected: taking the client's currency on every
save, which turns 50.00 EUR an hour into 50.00 USD when somebody corrects the name of the project;
never following it, which leaves the projects of a client that was entered in the wrong currency in
that one; moving the projects that convert and leaving the others, which nobody would notice.

### D2: The rate of a client that follows the default changes with it

Such a client shows its rate in the default currency, so the rate changes currency whether or not
anything is stored on the client. Rejected: storing the old default currency on the client, which
stops it from following; leaving the stored number, which turns 50.00 EUR an hour into 5,000 JPY.

## Known limits

- GAP-170: `project.updated` is also sent for a moved project in the trash.
