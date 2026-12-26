# Document pricing

How an invoice, a proposal or a credit note gets its amounts from its lines, and what each line
shows of the numbers it was priced from, on a page, on a document and through the API.

## Status

verified

## Requirements

### Requirement: A document is priced exactly and its lines add up to its total

The lines, discounts and tax of an invoice, a proposal and a credit note SHALL be computed by the
core operations of the `money` capability from the decimal text of its quantities, prices and
percentages.

- The totals of the lines SHALL add up to the total of the document, a late fee charged on an
  invoice aside.
- An invoice raised from a proposal SHALL start with the lines and totals of the proposal.
- A write that prices the lines of a document, or charges or adjusts a late fee on an invoice, SHALL
  be refused when an amount on the document would be outside the safe integer range.
- A credit note SHALL be refused when what is credited on its invoice would be outside that range.
- A late fee SHALL be priced on what is owed when it is charged, and an invoice that cannot be
  charged SHALL NOT keep the nightly sweep from the others.
- Saving a recurring schedule SHALL be refused when an amount on its invoice would be outside that
  range. An invoice with a retainer SHALL count as one with a year of hours beyond it.

#### Scenario: A price below a cent

- WHEN 12,345 units at 0.0042 EUR are proposed, credited or invoiced, by hand or by a recurring
  schedule
- THEN the document is 51.85, and an invoice raised from the proposal keeps the price of 0.0042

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

#### Scenario: Tax in a currency with no decimals

- WHEN an invoice has two lines of 333 JPY, each taxed at 10 %
- THEN each line is 366 with its tax, and the invoice is 732

#### Scenario: A document too large to hold

- WHEN an invoice, a proposal or a credit note is saved and an amount on the document would be above
  9,007,199,254,740,991 minor units
- THEN it is refused with a message, nothing is stored and no document number is used

#### Scenario: A credit note that takes its invoice past the limit

- WHEN 90,071,992,547,409.91 is credited on an invoice, and then another 0.01
- THEN the first credit note is issued, and the second is refused and not stored

#### Scenario: A recurring schedule whose invoice is too large to hold

- WHEN a recurring schedule is created or edited and an amount on its invoice would be above
  9,007,199,254,740,991 minor units
- THEN it is refused with the message an invoice gives, and no schedule is stored or changed

#### Scenario: A retainer whose overage would be too large to hold

- WHEN a recurring schedule whose lines are free is saved at 10,282,190,930.07 for each hour beyond
  its retainer
- THEN it is refused in the same way, and at 10,282,190,930.06 it is saved

#### Scenario: A late fee that makes the total too large to hold

- WHEN a late fee that is charged or adjusted would take the total of its invoice above
  9,007,199,254,740,991 minor units
- THEN the invoice keeps its fee and its total, and the other overdue invoices are still charged

#### Scenario: A late fee on an invoice with an amount that cannot be read

- WHEN the nightly sweep meets an overdue invoice whose stored total or credit note is outside the
  safe integer range
- THEN the invoice is logged as a fault and left unchanged, and the other overdue invoices are still
  charged

#### Scenario: A payment that is saved while late fees are charged

- WHEN the late fee is 5 %, 1,000.00 is overdue on an invoice, and 600.00 of it is paid or credited
  while the nightly sweep runs
- THEN the fee is 20.00 if the payment or the credit note was saved first, and otherwise 50.00

#### Scenario: Live totals while a value is being typed

- WHEN a quantity, price or discount typed in the form of a document cannot be read or is negative
- THEN it counts as zero in the live totals

#### Scenario: Live totals halfway through a decimal

- WHEN a quantity or a price is typed as far as "12."
- THEN it counts as 12 in the live totals

#### Scenario: Live totals of a document too large to hold

- WHEN what is typed in the form of a document makes the document too large to hold
- THEN every live total reads zero, and the form stays usable

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/services/__tests__/calculateInvoiceTotal.test.ts` `apps/web/features/invoices/__tests__/schemas.test.ts` `apps/web/features/invoices/__tests__/invoicePricing.integration.test.ts` `apps/web/features/invoices/__tests__/invoiceDecimals.integration.test.ts` `apps/web/features/invoices/__tests__/lateFees.integration.test.ts` `apps/web/features/invoices/__tests__/lateFeeAdjustment.integration.test.ts` `apps/web/features/invoices/components/InvoiceForm/__tests__/InvoicePricingSection.test.tsx` `apps/web/features/recurringInvoices/services/__tests__/refuseUnsafeInvoice.test.ts` `apps/web/features/recurringInvoices/__tests__/mutations.integration.test.ts` `apps/web/features/recurringInvoices/__tests__/generation.integration.test.ts` `apps/web/features/proposals/services/__tests__/calculateProposalTotal.test.ts` `apps/web/features/proposals/__tests__/schemas.test.ts` `apps/web/features/proposals/__tests__/proposalPricing.integration.test.ts` `apps/web/features/proposals/components/ProposalForm/__tests__/ProposalPricingSection.test.tsx` `apps/web/features/creditNotes/services/__tests__/calculateCreditNoteTotal.test.ts` `apps/web/features/creditNotes/__tests__/schemas.test.ts` `apps/web/features/creditNotes/__tests__/creditNotePricing.integration.test.ts` `apps/web/features/creditNotes/components/CreditNoteForm/__tests__/CreditNotePricingSection.test.tsx`

### Requirement: A line shows the numbers it was priced from

The quantity, the unit price, the discount and the tax percentage of a line SHALL be shown with
every decimal they have, in the number format of the instance's locale, wherever an invoice, a
proposal or a credit note shows them. A unit price SHALL be shown with at least the decimals of the
currency. A discount SHALL be shown the way it was typed, as a percentage or as an amount.

#### Scenario: A line of six decimals

- WHEN a line of 1.234567 hours taxed at 9.975 % is on a document whose locale is English
- THEN it reads 1.234567 and 9.975%

#### Scenario: A unit price

- WHEN one line at 0.0042 EUR and one at 95 EUR are on a document whose locale is English
- THEN their prices read €0.0042 and €95.00

#### Scenario: A line in another number format

- WHEN a line of 1.234567 hours at 0.0042 EUR taxed at 9.975 % is on a document whose locale is
  German
- THEN it reads 1,234567, 0,0042 € and 9,975%

#### Scenario: A line of whole numbers

- WHEN a line of two units taxed at 23 % is on a document
- THEN it reads 2 and 23%

#### Scenario: The discount of a credit note line

- WHEN the template of a credit note places the discount of its lines, and one line has 12.5 % off,
  one 5.00 EUR and one nothing
- THEN they read 12.5%, €5.00 and nothing

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/services/__tests__/invoiceRenderData.test.ts` `apps/web/features/invoices/components/__tests__/InvoiceLineItemsTable.test.tsx` `apps/web/features/invoices/__tests__/invoiceDecimals.integration.test.ts` `apps/web/features/proposals/services/__tests__/proposalRenderData.test.ts` `apps/web/features/proposals/components/__tests__/ProposalLineItemsTable.test.tsx` `apps/web/features/proposals/__tests__/proposalPricing.integration.test.ts` `apps/web/features/creditNotes/services/__tests__/creditNoteRenderData.test.ts` `apps/web/features/creditNotes/components/__tests__/CreditNoteLineItemsTable.test.tsx` `apps/web/features/creditNotes/__tests__/creditNotePricing.integration.test.ts`

### Requirement: The API returns unit prices and quantities as decimal strings

The public API and the MCP server SHALL return the quantity and the unit price of an invoice line as
decimal strings, with every decimal they have and no trailing zeros. The unit price SHALL be in
major units of the currency of the invoice, and the OpenAPI document and the MCP instructions SHALL
say so. Every other amount SHALL be an integer in minor units, and every percentage a number.

#### Scenario: A line below a cent

- WHEN an invoice with 12,345 units at 0.0042 is read through the API or by an MCP client
- THEN its line has the quantity `"12345"` and the unit price `"0.0042"`, both text

#### Scenario: A quantity that a JSON number cannot hold

- WHEN an invoice with 99,999,999,999,999.999999 units is read through the API
- THEN its line has the quantity `"99999999999999.999999"`

<!-- prettier-ignore -->
Enforced by: `apps/web/features/api/services/__tests__/serializers.test.ts` `apps/web/features/api/__tests__/routes.integration.test.ts` `apps/web/features/api/__tests__/openapi.integration.test.ts` `apps/web/features/mcp/__tests__/mcpServer.integration.test.ts`

## How it works

Each kind of document has its own calculator: `calculateInvoiceTotal.ts`,
`calculateProposalTotal.ts` and `calculateCreditNoteTotal.ts`, in the `services` folder of its
feature. Each prices what is stored and the live totals of its form. The invoice one prices every
invoice, whether typed, raised from a proposal, billed from unbilled work or generated from a
recurring schedule. A credit note has no discount of its own, only those of its lines, and is priced
in the currency of its invoice.

`line_items.unit_price` holds the price of a line as a decimal in major units, and the calculators
read it as it is. A recurring schedule keeps the prices of its lines the same way. A price that
starts as an amount becomes such a decimal through `toMajorUnits`: an hourly rate or a marked-up
expense in `billableConversion.ts`, and the overage rate of a recurring schedule in the `jobs.ts` of
its feature.

A document too large to hold is refused by the action that saves it, and a recurring schedule by
`refuseUnsafeInvoice.ts`, which its actions call. A job has no action to answer: that of a schedule
fails and raises no invoice if the hours beyond its retainer still make it too large, and the
nightly sweep skips the invoice it cannot add a late fee to and logs it.

The average on the credit notes page is the mean of the notes in the currency with the largest sum,
rounded once (`summarizeCreditNotes.ts`).

The PDF of a document prints its lines from `invoiceRenderData.ts`, `proposalRenderData.ts` or
`creditNoteRenderData.ts`. The built-in layout has no column for the discount of a line, so only an
owner's template shows it.

## Decisions

### D1: One calculator for each kind of document

An invoice, a proposal and a credit note have different rules today, such as a discount on the whole
document, and may come to differ more. Rejected: one calculator with a branch for each kind, where a
rule for credit notes could change the total of an invoice.

### D2: A unit price is a decimal in major units, not an amount

What is metered, such as a request or a message, can cost less than a cent, and the line is rounded
once, after the price is multiplied. Rejected: a price in minor units, which cannot be below one; an
integer at a finer scale, which every reader of the API would have to know to read a price.

### D3: Price a recurring schedule when it is saved

The job that raises its invoice runs with nobody there to lower a price, and would fail again on
every run. How many hours will be worked beyond a retainer is not known when it is saved, so they
count as a year of them, which is also how the rate of a timer is checked (`unbilled-work`).
Rejected: checking the lines alone, which lets a mistyped overage rate through until the first hour
beyond the retainer.

## Known limits

- GAP-159: a discount of zero reads `-€0.00` in the totals.
- GAP-179: an overage of more than a year of hours can still be too large, and the job of the
  schedule then fails.
