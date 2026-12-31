# audit-amount-currency — tasks

Each task is one commit whose body contains `Change: audit-amount-currency, task <n>`. Tick the box
in the same commit. A ticked box is a claim; `next-step` checks it against `git log`.

Tasks 1 to 3 bring the events in line, so that task 4 can turn the check on. There is no
`design.md`: the change has no UI to design and only `audit-trail` changes behaviour.

- [ ] 1. The audit entries of documents name the currency of their total
  - Do: in `apps/web/lib/audit/events.ts` add `currency: string` beside `totalCents` in
    `proposal.created`, `proposal.updated`, the forms of `invoice.created` and `invoice.updated`
    that hold it, `credit_note.deleted` and `recurring_invoice.generated`. Write it in
    `features/proposals/mutations.ts`, `features/invoices/mutations.ts`,
    `features/invoices/conversion.ts`, `features/creditNotes/mutations.ts` (from the deleted row)
    and `features/recurringInvoices/jobs.ts` (the currency the generated invoice was written with),
    all under `apps/web/`. The currency is the one of the record that was written. The form of an
    invoice made from billed work holds no amount and stays as it is.
  - Done when: each of those entries holds `currency`, proved in the integration tests of the four
    features with a record in a currency other than the instance default; an update that changes the
    currency records the new one.
  - Verify:
    `pnpm --filter @remit/web test:integration features/proposals/__tests__ features/invoices/__tests__ features/creditNotes/__tests__ features/recurringInvoices/__tests__`
- [ ] 2. The late-fee audit entries name their currencies, and the late-fee card reads it
  - Do: in `events.ts` add `currency: string` to `invoice.late_fee.applied`, to its `fixed` policy
    and to `invoice.late_fee.adjusted`. In `apps/web/features/invoices/`, `lateFees.ts` writes the
    currency of the invoice beside the fee and the currency of the policy beside the fixed amount,
    and `adjustInvoiceLateFee` in `mutations.ts` the currency of the invoice.
    `lateFeeAuditMetadataSchema` (`schemas.ts`) requires `currency` on a fixed policy,
    `InvoiceLateFeePolicySnapshot` (`types.ts`) carries it, and `InvoiceLateFeeCard.tsx` formats the
    fixed amount with it. Nothing shown changes.
  - Done when: a percentage fee on an invoice in a currency other than the default records the
    currency of the invoice; a fixed fee records both; an adjustment records it; the card shows a
    fixed amount in the currency of the policy.
  - Verify:
    `pnpm --filter @remit/web test:integration features/invoices/__tests__/lateFees features/invoices/__tests__/lateFeeAdjustment`
    and `pnpm exec vitest run InvoiceLateFeeCard`
- [ ] 3. The payment audit entries name the currency of their amounts
  - Do: in `events.ts` add `currency: string` to `PaymentAmounts`, and in `payment.stripe.rejected`
    rename `stripeCurrency` to `currency`. In `apps/web/features/payments/`, `AppliedPayment`
    (`paymentWrites.ts`) carries the currency of the locked invoice, and `mutations.ts` and
    `stripeWebhook.ts` write it.
  - Done when: recording, editing, deleting and restoring a payment, marking an invoice paid, and a
    recorded and a refused Stripe payment each write an entry with the currency, proved with an
    invoice in a currency other than the instance default.
  - Verify: `pnpm --filter @remit/web test:integration features/payments/__tests__`
- [ ] 4. An audit event that declares an amount without its currency does not compile
  - Do: in `events.ts`, constrain `AuditEventCatalog` so that every object in the metadata of an
    event, at any depth, in arrays and in each member of a union, that has a key ending in `cents`
    or `amount` (any case) must hold `currency: string`; an open record such as `Counts` or the
    arguments of `mcp.tool.called` is left alone. Export the type for its test only if the test
    needs it. Extend the comments above `AuditEventCatalog` and `AuditEventMap`. Add type tests in
    `apps/web/lib/audit/__tests__/events.test.ts`: accepted catalogs, and one `@ts-expect-error` for
    an amount with no currency, in one member of a union only, in a nested object, in an array, with
    a nullable and with an optional currency, and for a nullable amount. In
    `openspec/specs/audit-trail/spec.md` add the requirement "An amount in the metadata names its
    currency" and the decision on recognising an amount by its key, with what was rejected and what
    the type cannot see; in `openspec/specs/money/spec.md` remove the known limit GAP-150. State the
    rule where `.agents/rules/actions.md` describes audit metadata.
  - Done when: removing `currency` from any event that holds an amount fails `pnpm typecheck` and
    names the event; weakening the constraint leaves an unused `@ts-expect-error`, which fails it
    too.
  - Verify: `pnpm typecheck`, `pnpm exec vitest run apps/web/lib/audit tests/docs`
