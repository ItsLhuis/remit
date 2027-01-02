# billed-work-integrity — tasks

Each task is one commit whose body contains `Change: billed-work-integrity, task <n>`. Tick the box
in the same commit. A ticked box is a claim; `next-step` checks it against `git log`.

Read `proposal.md` and `design.md` first: a task names what to build, and the design says how. Paths
are under `apps/web/` unless they start with `openspec/`, `docs/` or `.agents/`. Integration tests
need `pnpm database:test:up`, and `pnpm database:test:migrate` after a schema change.
`test:integration` below stands for `pnpm --filter @remit/web test:integration`. "Both orders" means
a race with `holdTransaction` and `waitForBlockedConnections` that runs with either side first, ends
without a deadlock and checks what both sides stored.

- [ ] 1. The value of work has its own spec
  - Do: move "Work has one value, wherever it is shown", "Work too large to value is refused when it
    is saved", D2, D3, the limit GAP-179 and the part of "How it works" that explains them from
    `openspec/specs/unbilled-work/spec.md` to a new `openspec/specs/work-value/spec.md`, word for
    word. Number the decisions of each spec again and fix what refers to them, in
    `openspec/specs/document-pricing/spec.md` and `openspec/specs/money/spec.md` too.
  - Done when: no requirement is in both specs or in neither, and both keep their status.
  - Verify: `pnpm exec vitest run tests/docs`, and
    `grep -rc "Requirement: Work" openspec/specs/work-value/spec.md openspec/specs/unbilled-work/spec.md`,
    which gives 2 and 0
- [ ] 2. Invoiced work carries a mark of its own
  - Do: add `invoiced_at` to `database/schema/timeEntries.ts` and `expenses.ts`, with
    `chk_<table>_invoiced` on `invoiced_in_id` and the two partial indexes on `invoiced_at IS NULL`;
    generate the migration; declare it in `database/dataClasses/` and in
    `features/dataExport/services/exportSubgraphTables.ts`. Create `features/invoices/billedWork.ts`
    with `stampBilledWork`, used by `features/invoices/billing.ts` and, through `systemWrites.ts`,
    by `features/recurringInvoices/jobs.ts`. Make every reader of the proposal's second table read
    the mark, and every predicate on `invoiced_in_id IS NULL`. Let the factories set the mark with
    the invoice.
  - Done when: work of a purged issued invoice reads as invoiced in the lists, their filter and
    totals, the CSV and the dashboard, and cannot be billed by a user or a schedule; the spec has
    "An issued invoice keeps its work"; `docs/architecture/ARCHITECTURE.md` describes the mark.
  - Verify:
    `test:integration features/trash features/invoices features/recurringInvoices features/timeTracking features/expenses features/dashboard features/dataExport features/api features/mcp`
    and `pnpm exec vitest run --project web database/__tests__`
- [ ] 3. Work of a purged invoice can be deleted
  - Do: in `features/timeTracking/services/` and `features/expenses/services/` add the pure
    functions that say whether work can be edited and deleted. Use them in the mutations, under the
    lock that `softDeleteTimeEntry` has, and in the menu and the selection of both lists. The button
    that bills a selection counts only rows without the mark.
  - Done when: such work is deleted, is refused for editing with today's message, and comes back
    from the trash with its mark; work that names an invoice is still refused for both; the spec
    says so.
  - Verify:
    `test:integration features/timeTracking/__tests__/mutations.integration.test.ts features/expenses/__tests__/mutations.integration.test.ts`
    and the unit tests of the new functions
- [ ] 4. A client is kept while an expense names it
  - Do: extend and rename `readNamingDocuments` and what follows from it as `design.md` states, in
    `features/trash/` (`purge.ts`, `purgeFacts.ts`, `queries.ts`, `services/purgeSchedule.ts`,
    `components/TrashSection/PurgeScheduleCell.tsx`), and change the two messages in
    `lib/i18n/locales/en.tsx`.
  - Done when: all purge cases of the proof pass: an invoiced expense whose project is in the trash
    too; one on the client only; an expense that was never invoiced on a project that is not in the
    trash, which stops the whole purge before this task; a client held by a live expense while the
    rest of the trash goes; a client and its expense due in one run; the date in the trash; and the
    whole path, an issued invoice purged, its expense deleted and purged, and then the client. The
    rule is in "An issued invoice keeps its work".
  - Verify: `test:integration features/trash` and
    `pnpm exec vitest run --project web features/trash`
- [ ] 5. A project with invoiced time stays with its client
  - Do: in `features/projects/mutations.ts` make `requireMovable` also refuse when a time entry of
    the project has the mark, in the trash or not, with `clientChangeBlocked`. Change the two
    requirements of `openspec/specs/currency-changes/spec.md`, and add the move and the erasure to
    "An issued invoice keeps its work" in `openspec/specs/unbilled-work/spec.md`.
  - Done when: the move is refused for time on an invoice that names no project, on one that names
    another project, and on a purged one; a project whose time is not invoiced still moves in the
    same currency; moving against billing by a user and by a schedule passes in both orders; a test
    in `features/clients/__tests__/forget.integration.test.ts` proves that no invoiced work survives
    an erasure, with no change to `features/clients/forget.ts`.
  - Verify:
    `test:integration features/projects features/clients/__tests__/forget.integration.test.ts features/timeTracking/__tests__/mutations.billing.integration.test.ts`
- [ ] 6. The API and MCP say whether work is invoiced
  - Do: add `invoiced` to the time entry and expense schemas of `features/api/responseSchemas.ts`
    and to `features/api/services/serializers.ts`. Say in the descriptions of the schemas and of the
    MCP tools that `invoiceId` is null for invoiced work whose invoice was purged.
  - Done when: the field is in the answers of both endpoints and both tools and in the OpenAPI
    document, and is true with a null `invoiceId` for work of a purged invoice.
  - Verify: `test:integration features/api features/mcp` and
    `pnpm exec vitest run --project web features/api features/mcp`
- [ ] 7. Billed work names its line
  - Do: add `invoice_line_id` with its key and index to both tables and to `chk_<table>_invoiced`,
    and `uq_line_items_id_invoice_id`; drop the two source columns of `line_items`; generate that
    migration. Add the deferred `fk_<table>_invoice_line` in a hand-written one whose header says
    why. Let planned lines list their work, let the line writes return ids by position, and stamp
    the line of each id, `updated_at` included. Key the preview rows of `BillableWorkSheet` by that
    work. Update the data classes, the export, `ARCHITECTURE.md` and the demo seed types.
  - Done when: each entry of a grouped line names it, and hours of a retainer name none; a new
    schema test in `database/__tests__/` covers a wrong line, a mark that is missing, and the delete
    of a line and of an invoice, with the keys in migration order and in name order; billing at the
    scale of `billingScale.integration.test.ts` passes; the spec has "Billed work names the line
    that bills it".
  - Verify:
    `test:integration database features/invoices features/recurringInvoices features/dataExport scripts/core`
    and `pnpm exec vitest run --project web features/invoices database`
- [ ] 8. The demo seed bills its own work
  - Do: change `scripts/core/seedDemo/plan.ts`, `types.ts` and `runSeedDemo.ts` as `design.md`
    states.
  - Done when: for every size, each seeded line that bills work has its quantity and price from work
    of the project of its invoice, that work is marked, drafts and issued invoices both bill work,
    and some billable time and a rebillable expense stay unbilled; a reseed works twice in a row.
  - Verify: `test:integration scripts/core` and
    `pnpm exec vitest run --project web scripts/core/seedDemo`
- [ ] 9. An expense cannot change while it is billed
  - Do: state the whole lock order in `database/projectLock.ts` and `.agents/rules/database.md`.
    Make `updateExpense` and `softDeleteExpense` one transaction each, with their audit entry,
    reading mark, currency and receipt from the locked row. In `billing.ts` always call
    `lockForBilling`, lock the planned expenses and entries with `lockUnbilledWork`, and let
    `confirmPlan` read only what is held. Correct the comment on expenses in
    `features/clients/forget.ts`.
  - Done when: both orders pass for editing and deleting an expense against billing it, with and
    without time in the selection, for two billings of one expense, and for two edits of which one
    replaces the receipt; work of a stale selection that the plan left out is not billed when its
    mark is cleared at that moment, which the test does by hand in a held transaction, because
    nothing releases work yet; a refused edit leaves no upload. "Invoiced time does not change"
    becomes "Invoiced work does not change" and GAP-152 leaves the spec.
  - Verify:
    `test:integration features/expenses features/invoices/__tests__/billing.integration.test.ts features/timeTracking features/clients/__tests__/forget.concurrency.integration.test.ts`
- [ ] 10. Work is only added to a draft
  - Do: in `billing.ts` lock the target invoice after `lockForBilling` and before the work, and
    check its status, currency and client on the locked row.
  - Done when: both orders pass for adding work against sending and against deleting the draft, and
    a refusal leaves the work unbilled and the invoice unchanged; the spec has "Work is only added
    to a draft" and GAP-154 leaves it.
  - Verify: `test:integration features/invoices/__tests__`
- [ ] 11. The purge and the reset lock what they change
  - Do: in `features/trash/purge.ts` lock the schedules and the invoices, live ones included, then
    the expenses and the time entries the deletes reach, as `design.md` states. In
    `scripts/core/domainData/deleteDomainRows.ts` lock the invoices after the projects. In
    `features/creditNotes/mutations.ts` make `softDeleteCreditNote` and `restoreCreditNote` lock the
    invoice before the note.
  - Done when: purging a task, a project, an invoice, and a schedule with a task of its hours passes
    in both orders against billing several entries to a new and to a live draft, with entries whose
    stored order is not the order of their ids. When the other side commits first, the purge may be
    refused with 40001 and then passes when it runs again; a deadlock fails the test. Three more
    pairs end without a deadlock in both orders: a reset against saving a draft and against
    withdrawing and restoring a credit note; restoring a credit note that is due against the purge;
    and the recurring job against the purge of its template and of a task of its hours. The purge
    deletes what it did, and GAP-174 is fixed.
  - Verify:
    `test:integration features/trash scripts/core/resetData features/timeTracking features/creditNotes features/recurringInvoices`
- [ ] 12. Saving a draft keeps its lines and the work on them
  - Do: send the line ids and `updatedAt` from `getInvoiceForEdit` through `InvoiceForm` to
    `updateInvoice`, with `keyName` in `InvoiceLineItemsField`. Write the save as the six steps of
    `design.md`, with `releaseLineWork` in `billedWork.ts`. Add the message for a draft that
    changed. Record the released counts in the audit entry and refresh the time and expense pages.
  - Done when: removing the first and a middle line, adding lines, changing the order and all three
    at once store what was sent, keep the links of kept lines and release the rest; removing the
    overage line of a retainer releases nothing; a stale save is refused after another save, a
    billing and a sending; an id of another invoice, an unknown one and a repeated one are refused
    and change nothing. Both orders pass for two saves, for a save against billing to the draft,
    against an edit of a released entry, against the erasure, and against the purge of a task, a
    project, an invoice, and a schedule with a task of its hours. Billing a stale selection while a
    save releases part of it does not bill that part, also when it is edited or deleted at once. A
    component test removes a line, adds one and finds the ids of the kept lines in the call. The
    spec has "Work taken off a draft is billable again" and GAP-153 leaves it.
  - Verify:
    `test:integration features/invoices features/clients/__tests__/forget.concurrency.integration.test.ts features/trash`
    and `pnpm exec vitest run --project web features/invoices`
- [ ] 13. Deleting a draft releases its work, and restoring it takes the work back
  - Do: add `invoices.released_work`, its zod schema, migration, data class and export exclusion.
    Make `softDeleteInvoice` and `restoreInvoice` in `features/invoices/trashMutations.ts`
    transactions as `design.md` states, with `releaseInvoiceWork` and `takeBackReleasedWork`, their
    audit counts and the refused restore's message. Refresh the time and expense pages.
  - Done when: a deleted draft releases all its work, hours of a retainer included, and the next run
    counts them, the included ones too, against its pool; an issued invoice releases nothing. A
    restore brings back every link, those without a line too. It is refused, with nothing changed,
    when one entry or expense was edited, deleted, deleted and restored, deleted for good, billed,
    billed and released again, or moved to another client, and the earlier of two deleted drafts
    that held the same work is refused. Both orders pass for deleting against sending, for restoring
    against billing, an edit and a project move, and for both against the erasure and the same four
    purges as task 12. Billing a stale selection while a delete releases part of it does not bill
    that part. The spec says all of it under "Work taken off a draft is billable again".
  - Verify:
    `test:integration features/invoices features/trash features/recurringInvoices features/projects features/clients/__tests__/forget.concurrency.integration.test.ts features/dataExport`
    and `pnpm exec vitest run --project web database/__tests__`
- [ ] 14. A time entry keeps its rate
  - Do: split `resolveEntryRate` in `features/timeTracking/mutations.ts` and compare with the locked
    entry, as `design.md` states. Change "An inherited rate keeps its number" and "How it works" in
    `openspec/specs/currency-inheritance/spec.md`, and remove GAP-166 from it.
  - Done when: after the rate of the task, project, client and instance changed, an edit of the
    note, the times or the billable flag keeps the stored rate and records `kept`; another project,
    another task, a new own rate and a cleared one each work it out again; an entry that keeps its
    rate is saved although the inherited one cannot be converted, and one that does not is refused
    as today.
  - Verify: `test:integration features/timeTracking`
