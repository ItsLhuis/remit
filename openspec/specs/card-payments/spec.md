# Card payments

How an amount crosses between Remit and Stripe when a client pays an invoice by card from its public
page, so that the card is charged what the invoice asks for and the invoice records what was
charged.

## Status

draft

## Requirements

### Requirement: A card charge equals the outstanding balance

The system SHALL ask Stripe for exactly the outstanding balance of the invoice, written at the scale
Stripe gives the currency, and SHALL record on the invoice exactly the amount Stripe reports as
received. It SHALL refuse and audit, and never round, a received amount that has no exact value in
Remit.

#### Scenario: A currency Stripe takes in major units

- WHEN a client pays an invoice of 500 JPY, or one of 7 MGA
- THEN Stripe is asked for `500`, or for `7`, and the payment recorded settles the invoice

#### Scenario: A currency with no decimals that Stripe takes with two

- WHEN a client pays an invoice of 5 UGX or 5 ISK
- THEN Stripe is asked for `500`, and a payment of 5 settles the invoice

#### Scenario: A currency with two decimals

- WHEN a client pays an invoice of 12.34 EUR
- THEN Stripe is asked for `1234`, and a payment of 12.34 settles the invoice

#### Scenario: A received amount that does not convert

- WHEN a signed event reports `450` received in UGX, or any amount in KWD, for an invoice in that
  currency
- THEN no payment is recorded, and the audit entry `payment.stripe.rejected` holds the integer and
  the currency Stripe reported, with no amount of Remit's

<!-- prettier-ignore -->
Enforced by: `apps/web/features/payments/services/__tests__/stripeAmount.test.ts` `apps/web/features/payments/__tests__/stripeCheckout.integration.test.ts` `apps/web/features/payments/__tests__/stripeWebhook.integration.test.ts` `apps/web/database/__tests__/amountScale.integration.test.ts`

### Requirement: Card payment is offered only for what Stripe can charge exactly

The public invoice page SHALL offer card payment, and the system SHALL open a Checkout Session, only
when Stripe's documentation gives a rule for the invoice's currency and that rule can write the
outstanding balance exactly.

#### Scenario: A currency with no rule

- WHEN an invoice is in KWD or IQD, and the instance takes cards
- THEN its page shows the bank details, or that there is no payment method, and no session is opened

#### Scenario: An amount Stripe cannot write

- WHEN 7.50 MGA is outstanding, which Stripe takes only in whole ariary
- THEN card payment is not offered, and it is once 7 MGA is outstanding

#### Scenario: A checkout requested anyway

- WHEN a checkout is requested for an invoice that cannot be paid by card
- THEN the answer is the one an unknown link gets, and only the log says why

<!-- prettier-ignore -->
Enforced by: `apps/web/features/payments/services/__tests__/stripeAmount.test.ts` `apps/web/features/payments/services/__tests__/invoiceCheckout.test.ts` `apps/web/features/payments/__tests__/stripeCheckout.integration.test.ts` `apps/web/features/invoices/__tests__/publicInvoice.integration.test.ts`

## How it works

`apps/web/features/payments/services/stripeAmount.ts` holds Stripe's rules and converts in both
directions. It reads the scale of a stored amount from `getAmountDigits`, like every helper of the
`money` capability that reads or writes a stored amount in a currency, and returns null for an
amount it cannot convert exactly.

`decideInvoiceCheckout` (`services/invoiceCheckout.ts`) decides whether an invoice can be paid by
card and for how much. `stripeCheckout.ts` opens the session from that decision, and
`apps/web/features/invoices/publicQueries.ts` offers card payment from the same one.

`stripeWebhook.ts` converts what Stripe received by the currency of the payment intent, not of the
invoice. `recordStripePaymentWrite` then refuses an intent whose currency is not the invoice's, and
an amount that did not convert.

A rule says how Stripe writes an amount, not that Stripe accepts the charge. In a two-decimal
currency Stripe does not support, or below its minimum charge, the page offers card payment and the
session fails to open: the client is told the payment could not start, and nothing is charged.

## Decisions

### D1: Only the rules Stripe's documentation states

The lists in `stripeAmount.ts` are copied from Stripe's
[Supported currencies](https://docs.stripe.com/currencies) page. A currency the page gives no rule
for, as every one with three decimals, takes no card payment. The page states its two-decimal
default for the currencies Stripe supports, so the default is applied only to current currencies: a
withdrawn code such as BGN, or a fund code such as COU, is not assumed to be supported, although
both have two decimals, and takes no card payment either. Rejected: deriving the scale from ISO
4217, which is wrong for MGA, ISK and UGX; guessing it for the rest, which charges a multiple or a
fraction of what is due and settles the invoice all the same.

### D2: Refuse an inexact amount

An amount that does not convert is refused in both directions. Rejected: rounding it, which charges
or records a sum that is not on the invoice.

## Known limits

- GAP-8: Every amount is stored in hundredths, so tax or a discount can leave an invoice in a
  currency with no decimals owing a fraction, such as 621.15 JPY, which cannot be paid by card.
