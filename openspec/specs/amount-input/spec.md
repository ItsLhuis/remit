# Amount input

What a form accepts for a currency, an amount, a price, a quantity or a percentage, which currency a
typed amount is read in, and how a stored value is shown in the form that edits it.

## Status

verified

## Requirements

### Requirement: A record takes a currency that can be chosen, or the one it holds

A write whose currency the user chooses SHALL accept only a code of the ISO 4217 table (`money`)
that has a minor unit and is either current and not a fund code, or the one the record already
holds. A record whose currency is copied from another record SHALL get that currency, withdrawn or
not.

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

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/currencies.test.ts` `apps/web/components/ui/__tests__/CurrencySelect.test.tsx` `apps/web/features/clients/components/__tests__/ClientForm.currency.test.tsx` `apps/web/features/clients/__tests__/mutations.integration.test.ts` `apps/web/features/leads/__tests__/mutations.integration.test.ts` `apps/web/features/invoices/__tests__/mutations.currency.integration.test.ts` `apps/web/features/invoices/__tests__/billing.integration.test.ts` `apps/web/features/proposals/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `apps/web/features/expenses/__tests__/mutations.integration.test.ts` `apps/web/features/settings/business/__tests__/mutations.integration.test.ts` `apps/web/features/setup/__tests__/mutations.integration.test.ts` `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/creditNotes/__tests__/mutations.integration.test.ts` `apps/web/features/payments/__tests__/mutations.integration.test.ts`

### Requirement: Input that cannot be stored exactly is refused

An amount, a quantity, a unit price or a percentage SHALL be stored exactly as it was typed or
refused with a message. It SHALL NOT be rounded, and one that is refused SHALL NOT be saved as none.

- The quantity of a line of an invoice, a proposal, a credit note or a recurring schedule SHALL be
  above zero, with at most 14 digits before the decimal point and six after it.
- The unit price of such a line SHALL be 0 or more, with at most 18 digits before the decimal point
  and ten after it, whatever the currency.
- The percentage of a tax rate, a late fee, or a discount on one of those four SHALL be from 0 to
  100, with at most six decimals.
- The markup of an expense SHALL be 0 or more and below 1000, with at most six decimals.
- An amount SHALL be 0 or more, a payment above 0, inside the safe integer range and with at most
  the decimals of its currency, trailing zeros included. The message SHALL say how many decimals the
  currency takes, or that the amount is too large.
- The buttons of a number field SHALL add and take off its step exactly, so 0.2 and 0.01 make 0.21.

#### Scenario: Six decimals

- WHEN a line of 1.234567 hours taxed at 9.975 % is saved on an invoice
- THEN the invoice, its document and the API give back 1.234567 and 9.975, and saving the form again
  changes nothing

#### Scenario: One decimal too many

- WHEN a quantity of 1.2345678, a percentage of 9.1234567 or a price of 0.00000000001 is entered
- THEN it is refused with a message that names the limit, and nothing is stored

#### Scenario: An amount with more decimals than its currency

- WHEN a discount, a rate, a budget, an expense, a payment or a late fee is entered as 12.345 in EUR
  or as 12.34 in JPY
- THEN it is refused with a message that EUR takes two decimals or JPY none, and nothing is stored

#### Scenario: More digits than are stored

- WHEN a quantity of 100,000,000,000,000 is entered on a line that costs nothing, or an amount of
  90,071,992,547,409.92 EUR on an expense, a project, a task, a time entry, a payment or in the
  settings
- THEN it is refused with a message, nothing is stored and no error is logged

#### Scenario: The largest amount there is

- WHEN a project has a budget and a rate of 9,007,199,254,740,991 minor units
- THEN the API lists the project with both

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/decimal.test.ts` `packages/core/__tests__/money.test.ts` `packages/core/__tests__/money.typedAmounts.test.ts` `apps/web/components/ui/__tests__/NumberInput.test.tsx` `apps/web/database/__tests__/decimalColumns.test.ts` `apps/web/lib/utils/__tests__/amounts.test.ts` `apps/web/features/invoices/__tests__/schemas.test.ts` `apps/web/features/invoices/__tests__/invoiceDecimals.integration.test.ts` `apps/web/features/invoices/__tests__/mutations.discounts.integration.test.ts` `apps/web/features/invoices/__tests__/lateFeeAdjustment.integration.test.ts` `apps/web/features/invoices/components/InvoiceForm/__tests__/InvoiceForm.test.tsx` `apps/web/features/api/__tests__/routes.integration.test.ts` `apps/web/features/proposals/__tests__/schemas.test.ts` `apps/web/features/proposals/__tests__/proposalPricing.integration.test.ts` `apps/web/features/proposals/components/ProposalForm/__tests__/ProposalForm.test.tsx` `apps/web/features/creditNotes/__tests__/schemas.test.ts` `apps/web/features/creditNotes/__tests__/creditNotePricing.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/schemas.test.ts` `apps/web/features/recurringInvoices/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/components/RecurringInvoiceForm/__tests__/RecurringInvoiceForm.test.tsx` `apps/web/features/expenses/__tests__/schemas.test.ts` `apps/web/features/expenses/__tests__/mutations.integration.test.ts` `apps/web/features/expenses/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/expenses/components/ExpenseForm/__tests__/ExpenseForm.test.tsx` `apps/web/features/clients/__tests__/schemas.test.ts` `apps/web/features/clients/__tests__/mutations.integration.test.ts` `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/tasks/__tests__/mutations.integration.test.ts` `apps/web/features/timeTracking/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/payments/__tests__/schemas.test.ts` `apps/web/features/payments/__tests__/mutations.integration.test.ts` `apps/web/features/settings/tax-rates/__tests__/schemas.test.ts` `apps/web/features/settings/tax-rates/__tests__/mutations.integration.test.ts` `apps/web/features/settings/tax-rates/components/TaxRatesSettingsPage/__tests__/TaxRateFormDialog.test.tsx` `apps/web/features/settings/invoicing/__tests__/schemas.test.ts` `apps/web/features/settings/invoicing/__tests__/mutations.integration.test.ts`

### Requirement: An amount is read in the currency of its record

An amount on an invoice, a proposal, a recurring schedule, an expense or a client SHALL be read in
the currency its form names. Any other SHALL be read in the currency the database holds for the
record it belongs to, whatever currency the request names.

- The budget and the hourly rate of a project are in the currency the project has once it is saved,
  which is that of its client when it is new or moves to another client.
- The hourly rate of a task or of a time entry is in the currency of its project.
- A payment, a discount on a credit note and an adjusted late fee are in that of the invoice.
- The default hourly rate, the fixed late fee and the cap of a late fee are in the default currency
  of the instance.

#### Scenario: A request that names another currency

- WHEN the budget of a project in KWD is saved as 1.250 by a request that names EUR
- THEN the budget is 1.250 KWD and the project stays in KWD

#### Scenario: A task of a client in another currency

- WHEN a rate of 12.34 is saved on a task whose project is in JPY and whose client is in EUR
- THEN it is refused with a message that JPY takes no decimals, and the task is unchanged

#### Scenario: A project that moves to a client in another currency

- WHEN a project in EUR with a budget of 750.00 is moved to a client in JPY
- THEN it is refused and stays with its client, until its budget is entered as 750

<!-- prettier-ignore -->
Enforced by: `apps/web/lib/utils/__tests__/amounts.test.ts` `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/tasks/__tests__/mutations.integration.test.ts` `apps/web/features/timeTracking/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/payments/__tests__/mutations.integration.test.ts` `apps/web/features/creditNotes/__tests__/creditNotePricing.integration.test.ts` `apps/web/features/invoices/__tests__/lateFeeAdjustment.integration.test.ts` `apps/web/features/settings/invoicing/__tests__/mutations.integration.test.ts`

### Requirement: A form checks what is on screen

A discount, and the late fee in the settings, SHALL have the value its kind names, a percentage or
an amount. A value left behind by another kind SHALL NOT be checked or stored. Changing the currency
of a form, the kind of a discount or the type of the late fee, or switching late fees on, SHALL
check again what was typed and leave it as it is.

#### Scenario: A currency chosen after the amount

- WHEN an expense is entered as 12.34 in EUR and its currency is then changed to JPY
- THEN the amount still reads 12.34, and is refused until it or the currency is corrected

#### Scenario: A discount that gives way to none

- WHEN a fixed discount is entered as "10,00" and the kind of the discount is then changed to none
- THEN the document can be saved, with no discount

#### Scenario: A fixed late fee that gives way to a percentage

- WHEN the fixed late fee is entered as "10,00" and its type is then changed to a percentage of 5
- THEN the settings can be saved, with a late fee of 5 %

#### Scenario: Late fees that are switched on without a fee

- WHEN late fees are switched on, or their type is changed, and the fee on screen is empty
- THEN a message under it asks for the fee, and the settings cannot be saved without one

#### Scenario: A discount whose kind is chosen again

- WHEN a fixed discount of 10.00 EUR gives way to none, the currency is changed to JPY and the fixed
  discount is chosen again
- THEN the amount still reads 10.00, with a message that JPY takes no decimals

#### Scenario: A discount with no value

- WHEN a line of a recurring schedule has a fixed discount with no amount
- THEN the schedule is refused with a message, instead of billing the line at its full price

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/__tests__/schemas.test.ts` `apps/web/features/invoices/components/InvoiceForm/__tests__/InvoiceForm.test.tsx` `apps/web/features/proposals/__tests__/schemas.test.ts` `apps/web/features/proposals/components/ProposalForm/__tests__/ProposalForm.test.tsx` `apps/web/features/creditNotes/__tests__/schemas.test.ts` `apps/web/features/creditNotes/components/CreditNoteForm/__tests__/CreditNoteForm.test.tsx` `apps/web/features/recurringInvoices/__tests__/schemas.test.ts` `apps/web/features/recurringInvoices/components/RecurringInvoiceForm/__tests__/RecurringInvoiceForm.test.tsx` `apps/web/features/expenses/components/ExpenseForm/__tests__/ExpenseForm.test.tsx` `apps/web/features/clients/components/__tests__/ClientForm.currency.test.tsx` `apps/web/features/settings/invoicing/__tests__/schemas.test.ts` `apps/web/features/settings/invoicing/components/InvoicingSettingsPage/__tests__/InvoicingSettingsForm.test.tsx`

### Requirement: A form shows a stored value as text it accepts back

A form SHALL show a stored amount with the decimals of its currency, a unit price with at least
those, and a quantity or a percentage without trailing zeros. Saving the form again SHALL change
none of them.

#### Scenario: A price below a cent

- WHEN a line at 0.0042 EUR is saved on an invoice, a proposal or a recurring schedule, and another
  at 95
- THEN its form shows 0.0042 and 95.00, and saving it again changes nothing

#### Scenario: Amounts in currencies whose decimals are not two

- WHEN a rate, a payment or a late fee is 500 JPY or 1.250 KWD
- THEN its form shows 500 or 1.250, and saving it again changes nothing

<!-- prettier-ignore -->
Enforced by: `packages/core/__tests__/money.test.ts` `apps/web/features/invoices/__tests__/invoiceDecimals.integration.test.ts` `apps/web/features/proposals/__tests__/proposalPricing.integration.test.ts` `apps/web/features/recurringInvoices/components/RecurringInvoiceForm/__tests__/RecurringInvoiceForm.test.tsx` `apps/web/features/expenses/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/projects/services/__tests__/toProjectFormData.test.ts` `apps/web/features/projects/__tests__/mutations.integration.test.ts` `apps/web/features/tasks/services/__tests__/toTaskFormData.test.ts` `apps/web/features/tasks/__tests__/mutations.integration.test.ts` `apps/web/features/timeTracking/services/__tests__/toTimeEntryFormData.test.ts` `apps/web/features/timeTracking/__tests__/mutations.amounts.integration.test.ts` `apps/web/features/payments/components/InvoicePaymentsCard/__tests__/InvoicePaymentsCard.test.tsx` `apps/web/features/invoices/components/InvoiceDetailPage/__tests__/InvoiceLateFeeCard.test.tsx` `apps/web/features/settings/invoicing/__tests__/mutations.integration.test.ts`

## How it works

The schema of a form and that of its server action both refuse a code with no minor unit
(`hasCurrencyDigits`). The action then refuses a code a user cannot choose (`isSelectableCurrency`),
unless it is the one it reads from the row it is about to change; it takes nothing the browser says
about that row. Converting a lead creates its client through the client's own action. The public API
and the MCP server write no currency.

`CurrencySelect` offers `listSelectableCurrencies`, with the withdrawn code the edited record holds.
When the instance's default currency is a withdrawn one, the form of a new record shows no currency
as chosen, and saving is refused until the user picks one.

A project copies the currency of its client when it is created or moved to that client. An invoice
copies that of the proposal, the unbilled work or the recurring schedule it is raised from, and a
credit note and a payment that of their invoice. None of these writes checks whether the currency
can still be chosen.

A schema keeps an amount as the text that was typed, and the action converts it. Where the refusal
comes from depends on who knows the currency (`apps/web/lib/utils/amounts.ts`):

- A form that names its currency checks the amount in its schema (`refineAmounts`), so the message
  is on the field, and its action converts it with `requireAmount`.
- For the others the schema checks only that the text is an amount. The action reads the currency
  from the database, then checks and converts with `convertTypedAmount`, so the message is where the
  form shows an error of the save. The request may name a currency; the schema drops it.

`parseAmountToCents` in `packages/core/money.ts` does the conversion, and `getAmountRefusal` says
why it gives none. `formatCentsForInput` goes the other way.

A quantity, a unit price or a percentage is decimal text from the control to its column. Its limits
are those of the column, `QUANTITY_DECIMALS` and the constants beside it in
`packages/core/money.ts`. A column pads what it returns with zeros, which `toPlainDecimal` and the
formatters drop. The lines of a recurring schedule are the same text in a jsonb column with no
limits of its own, so `recurringInvoiceBlueprintSchema` checks them again whenever they are read.

## Decisions

### D1: Refuse a value that would have to be rounded

PostgreSQL rounds a value with more decimals than its column keeps, and says nothing. The document
would then be priced from a value nobody typed. Rejected: rounding with a warning, which leaves the
user to find out what was stored.

### D2: Take a currency the user does not choose from the database

The decimals of the currency decide which amount a text stands for. Where the user picks the
currency in the form, as on an invoice or an expense, it is stored with the amount, so the two
cannot disagree. A task, a payment or a budget takes its currency from another record. Rejected
there: a currency field sent by the form, which lets the browser decide the scale of a stored
amount.

### D3: A withdrawn currency stays with what already holds it

A client whose currency is withdrawn, as the lev was, still has a phone number to correct and
invoices to settle. Rejected: refusing every write in it, which would freeze those records;
accepting it on a new record, which would start new business in a currency that has ended.

## Known limits

- GAP-156: eight amount fields show the hint `0.00` in every currency.
- GAP-160: choosing a kind of discount and leaving its value empty disables Save with no message.
- GAP-161: a new invoice, proposal or expense starts in the default currency, also on a project in
  another one.
