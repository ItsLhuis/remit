# Document pricing

How an invoice, a proposal or a credit note gets its amounts from its lines, and what each line
shows of the numbers it was priced from.

## Status

draft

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

### Requirement: A line shows the numbers it was priced from

The quantity, the discount and the tax percentage of a line SHALL be shown with every decimal they
have, in the number format of the instance's locale, wherever an invoice, a proposal or a credit
note shows them. A discount SHALL be shown the way it was typed, as a percentage or as an amount.

#### Scenario: A line of six decimals

- WHEN a line of 1.234567 hours taxed at 9.975 % is on a document whose locale is English
- THEN it reads 1.234567 and 9.975%

#### Scenario: A line in another number format

- WHEN the same line is on a document whose locale is German
- THEN it reads 1,234567 and 9,975%

#### Scenario: A line of whole numbers

- WHEN a line of two units taxed at 23 % is on a document
- THEN it reads 2 and 23%

#### Scenario: The discount of a credit note line

- WHEN the template of a credit note places the discount of its lines, and one line has 12.5 % off,
  one 5.00 EUR and one nothing
- THEN they read 12.5%, €5.00 and nothing

<!-- prettier-ignore -->
Enforced by: `apps/web/features/invoices/services/__tests__/invoiceRenderData.test.ts` `apps/web/features/invoices/components/__tests__/InvoiceLineItemsTable.test.tsx` `apps/web/features/invoices/__tests__/invoiceDecimals.integration.test.ts` `apps/web/features/proposals/services/__tests__/proposalRenderData.test.ts` `apps/web/features/proposals/__tests__/proposalPricing.integration.test.ts` `apps/web/features/creditNotes/services/__tests__/creditNoteRenderData.test.ts` `apps/web/features/creditNotes/__tests__/creditNotePricing.integration.test.ts`

## How it works

Each kind of document has its own calculator: `calculateInvoiceTotal.ts`,
`calculateProposalTotal.ts` and `calculateCreditNoteTotal.ts`, in the `services` folder of its
feature. Each prices what is stored and the live totals of its form. The invoice one prices every
invoice, whether typed, raised from a proposal, billed from unbilled work or generated from a
recurring schedule. A credit note has no discount of its own, only those of its lines, and is priced
in the currency of its invoice. A line's unit price is stored as an amount and reaches the
calculator through `toMajorUnits`.

A document too large to hold is refused by the action that saves it. A job has no action to answer:
that of a recurring schedule fails and raises no invoice, and the nightly sweep skips the invoice it
cannot add a late fee to and logs it.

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

## Known limits

- GAP-8: Every amount is stored in hundredths, so a line in a currency with no decimals can be worth
  a fraction and be shown rounded: two lines of 333 JPY taxed at 10 % read 366 each, and their
  total 733.
