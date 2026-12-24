# Currency inheritance

What Remit does with an amount that has no currency of its own but takes the one of another record,
when it meets a record in a different currency. It covers the amounts of the late-fee settings.

## Status

draft

## Requirements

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

`apps/web/features/invoices/lateFees.ts` charges late fees as part of the nightly
`invoice.overdue.sweep` job. Each run reads the policy and the default currency from the settings,
and `assessLateFee` (`services/lateFee.ts`) decides on each invoice. It checks the currency last, so
an invoice that has another reason for owing no fee is not reported.

A skipped invoice stays unassessed, so every run looks at it again. If it is still unpaid, it is
charged by the first run after the cap is removed or the default currency becomes its own.

The owner can adjust only a fee that was charged, and enters the new one in the currency of the
invoice.

A fee that would make the total of its invoice too large to hold is refused by the
`document-pricing` capability.

## Decisions

### D1: Skip the fee when its amount is in another currency

Remit has no exchange rates, and a late fee is money asked of a client, so no fee is better than a
wrong one. Rejected: charging the same number in the currency of the invoice, which turns 40.00 EUR
into 40 JPY; charging a percentage without its cap, which can ask for more than the owner allows.

## Known limits

None.
