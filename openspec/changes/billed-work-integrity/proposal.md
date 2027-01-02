# billed-work-integrity

## Product position

Remit can lose billed work or charge figures nobody recorded. The defects are all in the step from
recorded work to an invoice, or in what later happens to that invoice:

- **GAP-153.** Saving a draft deletes its lines and writes them again. Work whose line was removed
  stays marked as invoiced on an invoice that does not charge for it, and nothing brings it back.
- **GAP-152.** An expense can be edited or deleted while it is billed. The invoice then charges one
  amount and the expense shows another.
- **GAP-154.** Billing reads that an invoice is a draft without holding it. A line can land on an
  invoice that is sent at that moment, after the client could read it.
- **GAP-166.** Correcting the note of an old time entry prices it at today's rate.
- **GAP-204.** A project can move to another client while its time is on an invoice of the first one
  that names no project, so that time outlives the erasure of the client it was billed to.
- **GAP-205.** Two people who edit the same draft overwrite each other, and the last save wins with
  no message.
- **GAP-174.** The purge can deadlock with billing, and would with saving, deleting and restoring a
  draft once these lock the work too.
- **The purge of a client.** A client in the trash is purged while expenses still name it. An
  expense then loses its client, or, on a project that is not in the trash, stops the whole purge on
  `chk_expenses_project_requires_client`, on every run.

Whoever bills time or expenses gains: work is billable or on an invoice, never lost between them,
and never charged at figures that changed on the way. It comes now because `issuance-series` freezes
issued invoices, and a wrong link would be frozen with them.

"Today" below is the code at `f64a2ae4`. Paths are under `apps/web/`.

## Decisions

Settled by the owner:

1. Each billed time entry or expense points at the invoice line that bills it. One line may bill
   several. The hours of a retainer are invoiced with no line: the overage line names no entry.
2. Removing a line from a draft makes its work billable again in the same transaction. Editing its
   text, quantity or price keeps the link. Removing the overage line of a retainer releases nothing:
   it waives the overage.
3. Deleting a draft releases all its work, the hours of a retainer included. Those hours, also the
   included ones, then count against the pool of the next run. An issued invoice never releases
   work.
4. The figures of a time entry or expense cannot change between being read and being billed, and a
   line is never added to an invoice that is no longer a draft.
5. A time entry keeps its rate unless its project, its task or its own rate changes.
6. Restoring a deleted draft takes its work back when all of it is untouched. Otherwise the restore
   is refused with "Work on this invoice was billed or changed after it was deleted. Bill it again
   instead", and the draft stays in the trash. Untouched means that every entry and expense still
   exists, is not deleted, is not invoiced, has not changed since the release, and still belongs to
   the client of the invoice, through its project for time. The draft remembers ids, never figures,
   and work deleted for good reads as missing.
7. Saving a draft is refused when the draft changed in any way since its form was opened, with "This
   invoice changed while you were editing it. Reload it and try again".
8. API v1 and MCP say whether a time entry or an expense is invoiced, true or false.
9. A project with any invoiced time cannot move to another client.
10. A client is kept while any expense names it, as it is while an invoice does.
11. Work that is marked as invoiced and names no invoice any more can be deleted, but not edited and
    not billed.
12. The screen does not say that removing a line or deleting a draft releases work.

## Scope

### In

#### 1. The link and the mark

`time_entries` and `expenses` hold three facts, which today are one column:

| Column            | Says                             | Empty when                                         |
| ----------------- | -------------------------------- | -------------------------------------------------- |
| `invoiced_at`     | The work is invoiced             | The work is billable, or was released              |
| `invoiced_in_id`  | The invoice, as today            | As above, or an issued invoice was purged          |
| `invoice_line_id` | The line of that invoice, if any | As above, or the time went to a retainer's invoice |

- **Why a separate mark.** Purging an issued invoice empties `invoiced_in_id` through its foreign
  key, and today that alone makes the work billable again. With `invoiced_at` it stays invoiced.
  Every reader that asks "is this invoiced?" reads `invoiced_at`.
- **What the database refuses:** a line of another invoice, and a link without the mark.
- **What goes:** `line_items.source_time_entry_id` and `source_expense_id`. They say the same from
  the other side, only for a line with one source, and every save of a draft empties them.
- No migration converts a row. All are generated except one key that Drizzle cannot express
  (`design.md`).

#### 2. Saving a draft

- The form sends the id of each line it was given and the `updated_at` the draft was loaded with.
  The save compares that value under the lock of the invoice. Every write to a draft moves it.
- Saving updates the lines that are still there, inserts the new ones and deletes the missing ones.
  A line that is removed and typed again is a new line, and bills no work.
- An id that is not a line of that invoice is refused, and the browser never names the work a line
  bills.

#### 3. Locks

The order of `database/projectLock.ts` is settings, client, project, task, time entry. Schedule,
invoice and expense go in before the time entry:

**settings → client → project → task → schedule → invoice → expense → time entry**, by id within a
table. A payment or a credit note comes after its invoice, so withdrawing and restoring a credit
note lock the invoice first.

This is the order in which the client erasure and the purge already delete, and a draft has to be
held before anyone can know which work it bills. `design.md` gives the locks of every path. An audit
entry that these writes make moves into their transaction, so the write fails when its entry cannot
be written, as time entries do already.

#### 4. The rate of a time entry

`updateTimeEntry` compares the locked entry with what was sent. With the same project, the same task
and the same own rate, the stored rate stays, whatever the task, project, client or instance charge
now. If one of the three changes, the rate is worked out again as today; clearing the own rate is
such a change. An entry that keeps its rate is not refused because of an inherited rate that its
currency cannot hold. The audit entry gives the source of a kept rate as `kept`.

#### 5. Invoiced work and its client

- **Moving a project** is refused, with today's `clientChangeBlocked` message, while it has any time
  with the mark, in the trash included. So the time on an invoice is always on a project of its
  client, and the erasure of a client, which deletes all time on its projects and all its expenses,
  leaves no invoiced work behind. The erasure needs no step of its own.
- **Purging a client.** Expenses join the records that hold a client (`readNamingDocuments`), with
  the window the inventory gives them, so the purge and the date in the trash keep agreeing. An
  expense that is due in the same run holds nothing, because expenses go before clients. What says
  "document" there and now also means an expense is renamed to "record".
- **Deleting work of a purged invoice** is allowed under the lock that refuses it for other invoiced
  work, and the lists offer it. Without it such an expense would hold its client for ever.

### Every path

**Paths that mark or release work:**

| Path                                                   | Today                                                                                                                                               | After                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bill to a new draft (`invoices/billing.ts`)            | Locks the time, not the expenses. Stamps the invoice                                                                                                | Locks both before pricing. Stamps mark, invoice and line                                                                                                                                                                                                                    |
| Bill to an existing draft                              | Reads the status without a lock (GAP-154)                                                                                                           | Holds the draft first. Sent or deleted meanwhile: refused with today's message, and nothing is billed                                                                                                                                                                       |
| Edit a draft (`updateInvoice`)                         | Rewrites all lines; removed work stays invoiced (GAP-153); the last save wins (GAP-205)                                                             | Kept lines keep their work, whatever else changes on them, the invoice's currency included. Removed lines release theirs, the overage line none. Refused when the draft changed since the form was opened                                                                   |
| Send, mark paid, late fee, payment, credit note        | Do not touch the mark                                                                                                                               | The same. A credit note releases nothing, because its invoice is issued                                                                                                                                                                                                     |
| Delete a draft (`softDeleteInvoice`)                   | Work stays invoiced on an invoice in the trash                                                                                                      | Releases all its work, all hours of a retainer too, in the same transaction, and remembers which it was                                                                                                                                                                     |
| Delete an issued invoice                               | Work stays invoiced                                                                                                                                 | The same                                                                                                                                                                                                                                                                    |
| Restore an issued invoice                              | Nothing to do                                                                                                                                       | The same                                                                                                                                                                                                                                                                    |
| Restore a deleted draft                                | Nothing to do: the work never left                                                                                                                  | Takes all of its work back when it is untouched, otherwise is refused (decision 6)                                                                                                                                                                                          |
| Create by hand or from a proposal                      | Bills no recorded work                                                                                                                              | The same                                                                                                                                                                                                                                                                    |
| Recurring invoice, no retainer                         | Bills no recorded work                                                                                                                              | The same                                                                                                                                                                                                                                                                    |
| Recurring invoice, retainer (`recurringInvoices/jobs`) | Stamps all unbilled time of the project with the invoice; only the overage has a line, which names no entry                                         | Also stamps the mark, and no line. Hours that a deleted draft released, the included ones too, count against the pool of the next run                                                                                                                                       |
| Edit invoiced work                                     | Refused; an expense only by an unlocked read (GAP-152)                                                                                              | Refused under the lock, for both, also when its invoice was purged                                                                                                                                                                                                          |
| Delete invoiced work                                   | Refused; an expense only by an unlocked read. Allowed once its invoice was purged, because the mark went with it                                    | Refused under the lock while it names an invoice. Allowed once it names none                                                                                                                                                                                                |
| Restore an expense or a time entry                     | Comes back unbilled, because invoiced work cannot be deleted                                                                                        | Comes back as it was deleted: unbilled, or still marked as invoiced when its invoice had been purged                                                                                                                                                                        |
| Move a project to another client                       | Refused while a document or an expense names the project. Time on an invoice that names no project, or another one, does not count (GAP-204)        | Also refused while the project has any invoiced time                                                                                                                                                                                                                        |
| Client erasure (`clients/forget.ts`)                   | Deletes the client's invoices and work. Invoiced time on a project that has since moved survives                                                    | The same code. No invoiced time can be on a project that moved, so none survives                                                                                                                                                                                            |
| Trash purge (`trash/purge.ts`)                         | Purging any invoice makes its surviving work billable again. Purging a client strips its expenses of it, or fails as a whole                        | A deleted draft holds no work by then. Work of a purged issued invoice stays invoiced, with no invoice to name. A client stays while an expense names it, and the rest of the trash goes. Locks the work it will change first, so it cannot deadlock with billing (GAP-174) |
| Reset and reseed (`scripts/core/domainData/`)          | Delete invoices and work                                                                                                                            | The same, with the invoices locked first; the new keys must not stop their delete order                                                                                                                                                                                     |
| Demo seed (`scripts/core/seedDemo/`)                   | Lines name time and expenses that are not marked, may be of another project and do not match the line, so the demo offers invoiced work for billing | Lines that bill work are planned from that work by `planBillableConversion`, and the work is marked. Some work of each kind stays unbilled                                                                                                                                  |

**Paths that only read the mark.** Each now reads `invoiced_at`, and released work shows up in it as
soon as the release commits:

| Reader                                       | Reads it for                                                         | After                                                                                                                                                          |
| -------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Time and expense lists                       | Badge, filter, unbilled totals, which rows can be selected or edited | Work of a purged invoice reads "Invoiced" and can be selected and deleted, never billed. Saving, deleting or restoring an invoice also refreshes these pages   |
| Expense CSV                                  | The "Invoiced" column                                                | No other change                                                                                                                                                |
| Billing sheet                                | Plans the selection; keys a preview row by its source                | A planned line lists all the work it bills                                                                                                                     |
| Dashboard                                    | "Ready to invoice"                                                   | No other change                                                                                                                                                |
| Reports                                      | Nothing: time and expense reports count all work                     | None. Moving a line never moves a report of time or expenses                                                                                                   |
| API v1 and MCP                               | `invoiceId`, and the `invoiced` filter                               | The filter reads the mark, and each answer gains `invoiced`, in its schema and description. `invoiceId` is null for work of a purged invoice, as the text says |
| Trash                                        | The date a client is purged                                          | Counts expenses among what holds the client; its two messages say "record" and "records"                                                                       |
| Data export                                  | `invoicedInId`, and the two source columns of `line_items`           | Exports the mark and the line of each entry and expense; the source columns go, and what a deleted draft remembers is left out. The data classes follow        |
| Public invoice, portal, PDF, email, webhooks | Nothing                                                              | None. Saving or deleting a draft sends the events it sends today                                                                                               |

The audit entries of a saved or deleted draft also give how many time entries and expenses it
released, and that of a restored draft how many it took back.

### Other records that name a client or a project

Every foreign key to `clients` and `projects` was read from the migrated schema, with every check on
those columns. Only expenses have either problem of the purge.

| Reference                                                                           | When the client or project is purged                                                                                                   |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `invoices`, `proposals`, `contracts` to a client                                    | They hold the client already                                                                                                           |
| `expenses` to a client                                                              | Lose it, or fail the purge. Fixed here                                                                                                 |
| `projects`, `client_contacts`, `recurring_invoices`, `attachments`                  | Go with the client, and `tasks`, `time_entries` and `attachments` with a project. The columns are not null, or the attachment cascades |
| `invoices`, `proposals`, `contracts`, `expenses`, `recurring_invoices` to a project | Keep their client and lose only the project, by design (`0002_document_parent_agreement.sql`). No check fails                          |
| `data_exports` to a client                                                          | Loses it, by design: the archive of an offboarding outlives the client (`database/schema/dataExports.ts`). The erasure deletes it      |
| `leads` converted to a client                                                       | Keeps the person's details after a purge and after an erasure, and can be converted again. It stops no purge: GAP-207                  |

### Proof

Interleaved transactions on real Postgres, with `holdTransaction` and `waitForBlockedConnections`
(`tests/integration/heldTransactions.ts`), as the time entry races are proved. Each pair runs in
both orders, and no order may end in a deadlock:

- editing, and deleting, an expense against billing it, in a selection with time and one without;
- adding work to a draft against sending it, deleting it, and saving it with a line removed;
- deleting a draft against sending it;
- two billings of one expense;
- billing a stale selection, part of it on a draft that releases it at that moment, against an edit
  and a delete of the released part;
- two edits of one expense, one of which replaces its receipt;
- the purge of a task, a project, an invoice, and a schedule with a task of its hours, against
  billing and against saving, deleting and restoring a draft, with several entries of the same task;
- a reset against saving a draft, and against withdrawing and restoring a credit note;
- restoring a credit note against the purge of that note, and the recurring job against the purge of
  its template and of a task of its hours;
- two saves of the same draft;
- editing a time entry against the removal of the line that bills it;
- a project that moves to another client against billing its time, by a user and by a schedule;
- restoring a draft against billing its released work, against an edit of it, and against its
  project moving to another client;
- the client erasure against saving, deleting and restoring a draft.

The existing races of time entries, erasure and purge must still pass unchanged.

Without a race:

- **Saving lines:** removing the first and a middle line, adding lines, changing the order, and all
  three at once; a component test that removes a line and adds another before saving, and finds the
  ids of the kept lines in what is sent.
- **The purge:** an invoiced expense whose project is in the trash too; one on the client only; an
  expense that was never invoiced on a project that is not in the trash; a client held by a live
  expense while the rest of the trash is purged; a client and its expense due in the same run; the
  date the trash shows for a client held by an expense; and the whole path, an issued invoice
  purged, its expense deleted and purged, and then the client purged.
- **The erasure:** no invoiced work survives it, with time billed to an invoice that names no
  project and to one that names another project of the client.
- **The schema:** deleting a line and an invoice with the keys in the order of a restored backup.

### Out

- Splitting a time entry, or billing a part of it.
- A way to release the work of an issued invoice. A credit note corrects the charge, and work to
  charge again is logged again.
- Showing on screen which work a line bills, or that an action releases work.
- Any text on screen other than the two refusals of decisions 6 and 7 and the two messages of the
  trash.
- Repricing time in bulk. An own rate on the entry does it one by one.
- Merging two edits of a draft: the second is refused.
- Frozen issued invoices, and GAP-203, both `issuance-series`.
- Converting data: development databases are recreated and reseeded.
- What planning found, registered as gaps: GAP-206 (a draft whose PDF was rendered is edited and
  then sent with the old PDF), GAP-207 (a converted lead outlives its client) and GAP-208 (the
  delete dialogs say that invoiced work cannot be deleted).

## Capabilities touched

- `unbilled-work` (`openspec/specs/unbilled-work/spec.md`)
- `work-value` (new; the requirements on the value of work, moved out of `unbilled-work`)
- `currency-inheritance` (`openspec/specs/currency-inheritance/spec.md`)
- `currency-changes` (`openspec/specs/currency-changes/spec.md`)

`docs/architecture/ARCHITECTURE.md` (the billed link) and `.agents/rules/database.md` (the lock
order) change with them.

## Spec impact

- Moved, word for word: "Work has one value, wherever it is shown" and "Work too large to value is
  refused when it is saved", with D2, D3 and GAP-179, from `unbilled-work` to `work-value`. The four
  requirements below would take `unbilled-work` past 300 lines.
- Added, in `unbilled-work`:
  - "Billed work names the line that bills it"
  - "Work taken off a draft is billable again": a removed line, a deleted draft, its restore, the
    refused save, and the hours of a retainer, which count against the pool of the next run
  - "An issued invoice keeps its work": the purge of the invoice, deleting work that names no
    invoice, the client that is kept while an expense names it, the project that cannot move, and
    the erasure
  - "Work is only added to a draft"
- Modified:
  - `unbilled-work` "Invoiced time does not change" becomes "Invoiced work does not change" and
    covers expenses.
  - `currency-inheritance` "An inherited rate keeps its number" says when an edit works the rate out
    again; "How it works" follows.
  - `currency-changes` "A project with documents or expenses stays with its client" also keeps a
    project with invoiced time, and "Logged time fixes the currency of its project" lets only a
    project whose time is not invoiced move in the same currency.
- Removed: the known limits GAP-152, GAP-153 and GAP-154 of `unbilled-work`, and GAP-166 of
  `currency-inheritance`.
- Unchanged behaviour that must survive: how work is valued, grouped, rounded and priced; the lines
  the billing sheet previews; what a retainer includes and charges; nothing of a selection is billed
  when part of it was billed elsewhere; a running timer is never invoiced; the number of a deleted
  draft is not used again; the totals of a draft after a save; what the purge deletes other than
  clients named by an expense; the erasure still succeeds while the client's records are in use.

## Open questions

None.

## Gate 1

approved
