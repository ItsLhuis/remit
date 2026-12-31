# audit-amount-currency

## Product position

An amount is stored as an integer in the minor unit of its currency, so the integer alone says
nothing: 500 is 5.00 EUR or 500 JPY. Most audit entries that hold an amount hold no currency
(GAP-150). The log is insert-only and sealed into a hash chain, so an entry written without its
currency can never be corrected. An accountant or an auditor who reads the log gains amounts that
can be read without the record, which may since have been deleted.

## Scope

- In:
  - Every audit entry whose metadata holds an amount also records the ISO 4217 code of that amount
    as `currency`, beside the amount in the same object.
  - The currency comes from the record the amount belongs to, never from the instance default when
    the record has its own.
  - `AuditEventMap` does not compile when an event, a member of a union, or an object nested in one
    declares an amount without `currency: string` beside it. A test proves it.
  - The late-fee card reads the currency of a fixed policy amount from the entry.
- Out:
  - Converting existing entries: Remit is unreleased.
  - A new amount in an entry that has none, such as the total of an invoice made from billed work.
  - A check at run time. `parseAuditMetadata` keeps checking only the kinds of values.
  - `EventMap` (`apps/web/lib/events/types.ts`), the in-process events, which are not stored.
  - Renaming the `*Cents` keys, which is `rename-minor-units`.

## Events reviewed

Every event of `apps/web/lib/audit/events.ts` was read. The ones that hold an amount:

| Event                                                       | Amounts                                  | Change                                                            |
| ----------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| `proposal.created`, `proposal.updated`                      | `totalCents`                             | adds `currency`, of the proposal                                  |
| `invoice.created`, `invoice.updated`                        | `totalCents`, in the forms that hold it  | adds `currency`, of the invoice                                   |
| `invoice.late_fee.applied`                                  | `feeCents`                               | adds `currency`, of the invoice                                   |
| `invoice.late_fee.applied`, `policy` of the kind `fixed`    | `amountCents`                            | adds `currency`, of the policy                                    |
| `invoice.late_fee.adjusted`                                 | `previousCents`, `feeCents`              | adds `currency`, of the invoice                                   |
| `credit_note.deleted`                                       | `totalCents`                             | adds `currency`, of the credit note                               |
| `payment.recorded`, `.updated`, `.deleted`, `.restored`     | `amountCents`, `amountPaidCents`         | adds `currency`, of the locked invoice, which its payments share  |
| `payment.stripe.recorded`                                   | `amountCents`, `amountPaidCents`         | adds `currency`, as above                                         |
| `payment.stripe.rejected`                                   | `amountCents` (nullable), `stripeAmount` | renames `stripeCurrency` to `currency`: both are in that currency |
| `recurring_invoice.generated`                               | `totalCents`                             | adds `currency`, of the generated invoice                         |
| `expense.created`, `expense.updated`, `credit_note.created` | `amountCents`, `totalCents`              | none: they already hold `currency`                                |
| `payment.stripe.checkout_started`                           | `amountCents`                            | none: it already holds `currency`                                 |

The late-fee policy is the one amount whose record has no currency of its own: the fixed fee is a
setting, held in the default currency. A fixed fee is charged only on an invoice in that currency,
so both currencies of the entry are then the same.

No other event holds an amount. The forms of `invoice.created` and `invoice.updated` for billed work
hold counts only. `client.*`, `project.*`, `task.updated` and `settings.*` name the amount fields
that changed, never their values. `time_entry.*` holds seconds and where the rate came from.
`report.*` and `expense.exported` hold filters and row counts. The arguments of `mcp.tool.called`
are an open object the type cannot look into; no tool takes an amount.

## Readers reviewed

| Reader                                                                                   | Reads                                    | Change                                                 |
| ---------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------ |
| `features/invoices/queries.ts`, `lateFeeAuditMetadataSchema` in `schemas.ts`, `types.ts` | the policy of `invoice.late_fee.applied` | reads `currency` of a fixed policy                     |
| `features/invoices/components/InvoiceDetailPage/InvoiceLateFeeCard.tsx`                  | the policy the query returns             | formats the fixed amount in the currency of the policy |
| `features/settings/mcp/queries.ts`                                                       | `mcp.tool.called`                        | none                                                   |
| `features/email/documentEmail.ts`                                                        | the occasion of `*.email_sent`           | none                                                   |
| `scripts/core/domainData/numberingCounters.ts`                                           | the numbering of the demo seed           | none                                                   |
| `scripts/core/keyRotation/progressTrail.ts`, `progress.ts`                               | the operation, table and backup path     | none                                                   |
| `scripts/core/restore/auditTrail.ts`                                                     | restore entries it writes again          | none                                                   |
| `features/auditChain/**` (sealer, verifier)                                              | the stored JSON, whatever its keys       | none                                                   |
| `features/dataExport/**`                                                                 | the whole table                          | none; the exported entries carry the new key           |

Paths are under `apps/web/`. `features/invoices/jobs.ts` reads which invoices have an
`invoice.overdue` entry, not its metadata.

## Capabilities touched

- `audit-trail` (`openspec/specs/audit-trail/spec.md`)
- `money` (`openspec/specs/money/spec.md`): a known limit only

## Spec impact

- Added: `audit-trail` "An amount in the metadata names its currency", and the decision on how the
  type recognises an amount.
- Modified: none.
- Removed: the known limit GAP-150 of `money`.
- Unchanged behaviour that must survive: which events are written, when, and in which transaction;
  what the late-fee card shows; what `parseAuditMetadata` refuses; the hash of an entry, which
  covers whatever keys its metadata has.

## How an amount is recognised

By its key. A key that ends in `cents` or `amount`, in any case, is an amount, which is how every
amount of the catalog is named today. A type cannot tell a count from an amount that is named
otherwise, so `rename-minor-units` must move this check together with the names; its backlog entry
says so.

## Open questions

None.

## Gate 1

approved
