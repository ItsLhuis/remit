# billed-work-integrity — design

Paths are under `apps/web/`. What was tried is marked as such; it ran on Postgres of the test stack
or on the installed libraries, outside the repository.

## Approach

### Columns, keys and checks

`time_entries` and `expenses`, both the same:

| Column            | Type          | Key                                              |
| ----------------- | ------------- | ------------------------------------------------ |
| `invoiced_at`     | `timestamptz` | none                                             |
| `invoiced_in_id`  | `uuid`        | `invoices (id)`, `ON DELETE SET NULL`, as today  |
| `invoice_line_id` | `uuid`        | `line_items (id)`, `ON DELETE SET NULL`, indexed |

- `chk_<table>_invoiced`: `invoiced_at` is set when `invoiced_in_id` or `invoice_line_id` is.
- `fk_<table>_invoice_line`: `(invoice_line_id, invoiced_in_id)` references
  `line_items (id, invoice_id)`, `ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED`. It only checks
  that the line is of that invoice. It needs `uq_line_items_id_invoice_id`. With either column null
  it checks nothing, which is the retainer and the purged invoice.
- The partial indexes `time_entries_unbilled_idx` and `expenses_unbilled_rebillable_idx` test
  `invoiced_at IS NULL`.
- `line_items` loses `source_time_entry_id` and `source_expense_id` with their keys and indexes, so
  the two tables can import `lineItems` without an import cycle.
- `invoices.released_work`, `jsonb`, nullable: what a deleted draft remembers.

**Why the agreement key is deferred.** Keys of one table fire in the order they were created, and a
restored backup creates them in another order than the migrations did, by name. All orders of the
three keys and of the cascade from invoice to line were tried. Checked at once, the key refuses the
delete of a line in every order where it fires before the key that empties `invoice_line_id`.
Deferred, every order gives the same result: a deleted line leaves the work on the invoice with no
line, a deleted invoice leaves only the mark, and a line of another invoice is refused. Drizzle
cannot say `DEFERRABLE`, so this key is a hand-written migration that says so in its header and must
survive the squash, like `0002_document_parent_agreement.sql`. The others are generated.

A refusal of this key comes at the commit, as an unexpected error. No path can cause it unless it
has a defect, so it needs no message.

### What a deleted draft remembers

`invoices.released_work` holds `{ timeEntries: [{ id, lineId }], expenses: [{ id, lineId }] }`, with
`lineId` null for the hours of a retainer. A zod schema reads it. It is null on every invoice that
is not a deleted draft with work: deleting writes it, restoring empties it.

**One column is the smallest storage that works.** The work is counted from the list, so an entry
deleted for good is an id that finds no row, not one that is missing from the list. A retainer has
no line to hang the memory on, so it belongs to the invoice.

**The moment of the release is `invoices.deleted_at`.** The delete takes one `Date` and writes it as
`deleted_at` of the invoice and as `updated_at` of all the work it releases. The work is unchanged
exactly when its `updated_at` still equals that value:

- Every app write to either table moves `updated_at`: Drizzle's `$onUpdateFn` does it, and
  `stampBilledWork`, which is raw SQL, sets it itself. That covers an edit, a delete, a restore from
  the trash and a billing. So work that was billed elsewhere and released again is refused too, as
  the message says, and of two deleted drafts that held the same work only the later one can take it
  back.
- The test is equality, not "not later". A write that waited for the row can carry an earlier time
  than the release, because Drizzle takes the time when it builds the statement.
- Both values are written by JavaScript, so neither has the microseconds of the column default.
- Foreign keys write without moving it: a purged task, receipt or project, or a removed user,
  empties its column. None of these is a figure, and none blocks the restore.
- Work that was deleted and restored in between is refused although its figures are the same.

**How others treat the column:**

- Purge and erasure: it goes with the invoice. Work they delete stays as an id that finds nothing.
- Data classes: `normal`, not free text, in the class of the invoice. It holds ids only.
- Data export: excluded, with the reason `internal`. It only serves to undo a deletion, and released
  work can since have been moved to another client, whose ids must not reach the export of this one.

### Locks of every path

The order is settings → client → project → task → schedule → invoice → expense → time entry. A
payment or a credit note comes after its invoice. Rows of one table are locked by id. `S` is
`FOR SHARE`, `U` is `FOR UPDATE`.

| Path                              | Locks, in order                                                                                                                                                                                             |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bill to a new draft               | settings U, client S, its projects S, expenses U, time entries U. Then the new invoice                                                                                                                      |
| Bill to an existing draft         | settings U, client S, its projects S, **the invoice U**, expenses U, time entries U                                                                                                                         |
| Save a draft                      | invoice U, expenses U, time entries U, both only of the removed lines                                                                                                                                       |
| Delete an invoice                 | invoice U; for a draft also its expenses U and time entries U                                                                                                                                               |
| Restore an invoice                | client S, its projects S, invoice U; for a draft with memory also the remembered expenses U and time entries U                                                                                              |
| Send an invoice                   | invoice, by its `UPDATE`, as today                                                                                                                                                                          |
| Withdraw or restore a credit note | invoice U, then the credit note, by its `UPDATE`                                                                                                                                                            |
| Recurring job                     | settings U, client S, its projects S, schedule U, time entries U, as today. Then the new invoice                                                                                                            |
| Edit an expense                   | the client it is to have S, that client's projects S, expense U                                                                                                                                             |
| Delete an expense                 | expense U                                                                                                                                                                                                   |
| Edit a time entry                 | settings S, client S, project S, time entry U, as today                                                                                                                                                     |
| Delete a time entry               | time entry U, as today                                                                                                                                                                                      |
| Edit or move a project            | settings S, both clients S, project U, as today                                                                                                                                                             |
| Client erasure                    | client U, its projects U, as today. Then it deletes invoices, expenses, time entries                                                                                                                        |
| Purge                             | clients and projects that are due U, as today, then the schedules U, the invoices U, the expenses U and the time entries U that it deletes or its keys write. Then it deletes in the order of the inventory |
| Reset and reseed                  | settings U, clients U, projects U, as today, then invoices U. Then it deletes in the order of the inventory                                                                                                 |

- **Invoice U, not the weaker lock of an `UPDATE`.** Giving work an `invoiced_in_id` takes a key
  share of the invoice. Only `FOR UPDATE` conflicts with it, so nothing can join the invoice after
  its work was read.
- **Billing prices only what it holds.** The plan, made before the transaction, gives the work it
  found unbilled, the entries too short to bill included. Billing locks those ids with
  `invoiced_at IS NULL` in the locking read, refuses the whole selection with today's
  `billableAlreadyInvoiced` when it gets fewer rows, and `confirmPlan` reads only the ids it holds.
  An id of the selection that the plan left out stays out, also when a draft releases it at that
  moment. Reading the whole selection again would price work that nobody holds. Work that was
  deleted or made not billable is still locked and then left out by `confirmPlan`, as today. The
  restore locks the same way, and refuses when it gets fewer rows than it remembers.
- **Billing always calls `lockForBilling`,** with the client of the plan, for expenses alone too.
- **The restore** reads the client of the invoice first, without a lock, which is safe because no
  write changes it. `lockClientsAndProjects` then holds the client and all its projects. Work that
  still belongs to the client is on one of them, and work that does not is refused, so the projects
  need not be read from the work. The state of the client and the project of the invoice is checked
  under these locks.
- **An edited expense** is scoped again under the locks. When its project moved to another client in
  between, the edit is refused with today's `projects.errors.clientJustChanged`. The mark, the
  currency and the receipt are those of the locked row: whether the receipt is kept is decided
  there, and the upload discarded after the commit is the one that row named. So two edits at once
  cannot bring back a receipt the first one removed. The object of a new receipt is checked in the
  store before the transaction; its upload row is written in it, so a refusal leaves none.
- **The move of a project** reads the mark after it holds the project. Billing and the restore hold
  the same project, so either they come first and the move sees the mark, or the move comes first
  and they find another client.
- **The purge locks what its foreign keys will write.** Its deletes empty columns and remove rows of
  invoices, expenses and time entries, in an order of their own, and of live ones too: an invoice
  loses a purged schedule, proposal, template or project. So after the clients and projects it
  locks, by id, the schedules that are due or that name a due template or a locked project or
  client, because a live schedule loses a purged template and the recurring job holds its schedule
  before the entries. Then it locks every invoice it will reach: the due ones, those that name a due
  schedule, proposal or template or a locked project or client, and those with a line that names a
  due tax rate. Then it locks the expenses and the time entries that are due or that name a due
  invoice, task or locked project. Locking only the due invoices would be worse than today: the
  purge would hold an entry and then wait for a live draft whose save waits for that entry. A row
  that changed after the snapshot of the purge refuses it (40001), and the queue runs it again. That
  also closes GAP-174, the deadlock with billing, which this change would otherwise extend to
  saving, deleting and restoring a draft.
- **Withdrawing and restoring a credit note** write the note and then lock its invoice. They lock
  the invoice first, as payments do. Otherwise they would cross the purge and the reset, which hold
  invoices before they delete credit notes.
- **Reset and reseed** delete the lines before the invoices, the reverse of a save. `lockParentRows`
  in `scripts/core/domainData/deleteDomainRows.ts` also locks the invoices, after the projects.
- **Erasure and purge** run at repeatable read and try again after a conflict, as today. A save that
  holds the invoice and waits for an entry is not waiting for the erasure, which reaches entries
  only after that invoice.
- The comment of `lockProject` states the whole order, and the one in `clients/forget.ts` that an
  edited expense is held before its project goes.

### Shared code

`features/invoices/billedWork.ts`, with no request context, so `systemWrites.ts` can give it to the
recurring job:

- `lockUnbilledWork`, `stampBilledWork` (mark, invoice, and a line for each id or none),
  `releaseLineWork`, `releaseInvoiceWork` and `takeBackReleasedWork`.
- `stampBilledWork` writes many rows with different lines in one `UPDATE ... FROM unnest(...)`, as
  `appendInvoiceLineItems` does for totals, and still fails when it stamps fewer than planned.

`planBillableConversion` gives each planned line `timeEntryIds` and `expenseIds` in place of the two
source ids. `writeInvoiceLineItems` and `appendInvoiceLineItems` return the ids of the lines in the
order they were given, by position and not by the order of `RETURNING`, which is how the work finds
its line.

### How a save writes the lines

`uq_line_items_invoice_position` is checked for each row as it is written, so moving lines in place
collides: `position + 1` on three lines failed when tried. Under the lock of the invoice:

1. On the locked row, check that the invoice is a draft and not deleted, and only then compare its
   `updated_at` with the one the form was loaded with. The browser sends that value, so it never
   replaces the check of the status.
2. Read the ids of the lines. Refuse when the form sends one that is not there, or one twice.
3. Lock and release the work of the lines that are gone, then delete those lines.
4. Move the remaining lines out of the way, in one statement: `position = -1 - position`. Negative
   positions are distinct from each other and from every final one.
5. Insert all lines of the form with their final positions, `ON CONFLICT (id) DO UPDATE`, in the
   batches `writeInvoiceLineItems` already uses. A kept line carries its id and is updated; a new
   one has none and is inserted. `id`, `invoice_id` and `created_at` of a kept line do not change.
6. Update the invoice.

Steps 3 to 5 were tried with the middle line removed, the order reversed and a line inserted.

A kept line is never deleted, because that would empty the `invoice_line_id` of its work. The order
on the form is the order that is stored, although the form offers only adding and removing today.

### The form of a draft

- **The line id.** `useFieldArray` of the installed version (7.92.0) puts its own key over a field
  called `id` in the `fields` it returns, and leaves the values of the form alone. Tried: after
  removing the middle of three lines and adding one, the submitted lines had the ids `a`, `c` and an
  empty one. The code still sets `keyName: "rowKey"`, so that `field.id` is the id of the line and
  not a random key that looks like one. A new line has an empty id, which the schema turns into
  null. `createInvoice` ignores it.
- **The loaded moment.** `getInvoiceForEdit` returns `updatedAt` as ISO text, and `updateInvoice`
  takes it back. The first value of the column comes from the database with microseconds. Both sides
  are compared as JavaScript dates, which drop them in the same way.
- **What moves it.** All app writes to `invoices` go through Drizzle. Billing, which also writes
  lines, updates the invoice after them, and the line writes that go around Drizzle are always
  followed by such an update. Storing a rendered PDF moves it too, so a form opened in the seconds
  after a schedule raised its draft can be refused once, although no field changed. Foreign keys do
  not move it: a purged template or project empties its column, as today.
- **After a refusal** the form keeps what was typed and shows the message where it shows errors.

### The rate of a time entry

`resolveEntryRate` locks the project and throws on an inherited rate that cannot be converted,
before the entry is locked. It is split: the first half locks the project, checks the task and
converts the own rate; then the entry is locked; then the rate is either the stored one, when
project, task and own rate are those of the locked entry, or worked out with today's refusals.
Starting a timer and logging by hand run both halves in a row. `rateSource` is `kept` for a stored
rate.

### The demo seed

Each invoice that bills work takes unbilled entries and expenses of its own project, and its lines
come from `planBillableConversion`. Lines with no recorded work stay as they are. The rows are
inserted in today's order and the marks are written last, because the work is inserted before the
lines. Drafts and issued invoices both bill work, and every project keeps some of it unbilled.

### Invoiced work with no invoice

`invoiced_at` set and `invoiced_in_id` null is work of a purged invoice, and nothing else produces
it. One pure function for each feature says whether work can be edited (no mark) and deleted (no
mark, or no invoice); the mutation asks it under the lock, and the list asks it for its menu and its
selection. The button that bills a selection counts only rows without the mark.

### The purge

- `readNamingDocuments` becomes `readNamingRecords` and gains `expenses`, by `client_id`, with the
  window of the inventory. `NamingDocument`, `namingDocuments`, `heldByDocuments`,
  `heldByLiveDocuments` and `documentCount` are renamed the same way.
- `selectDuePurges` adds the ids of expenses that are due to the ones it excludes. The inventory
  already has expenses before clients.
- An expense on a project names its client too (`chk_expenses_project_requires_client`), so reading
  `client_id` finds every expense that could fail the purge.

## Alternatives rejected

- **Reading the whole selection again under the locks of billing:** prices work that a draft
  released in between and that nobody holds.
- **Retrying a deadlock in the actions of a user,** as the erasure does: a retry in each of them,
  for an order the purge can keep.
- **The agreement key checked at once:** works in the order the migrations create the keys, and
  fails after a restore.
- **One composite key that empties the line,** with no single key to the line: leaves a line id that
  points at nothing when the invoice key fires first.
- **No agreement key:** smaller, and a wrong stamp would then show only in a wrong release.
- **The invoice read through its line,** with no `invoiced_in_id`: a retainer has no line.
- **A boolean mark:** says less than the time, for the same column.
- **Keeping an issued invoice while work names it,** instead of the mark: the window of the owner
  would never apply to an invoice that billed anything.
- **For the memory:** pointers left on the work, which need two columns on each table and a count on
  the invoice, because deleted work would otherwise vanish from it; ids on the lines, which have no
  place for a retainer; a table of its own, which holds the same and needs keys, data classes and an
  export; a copy of the figures, which the owner ruled out and `updated_at` makes unnecessary.
- **A release time in the memory:** `deleted_at` is the same moment.
- **Locks with the time entry before the invoice:** the draft says which entries to lock, so they
  would be read unlocked and read again.
- **For the lines:** deleting and inserting them again with the same ids, which empties the links;
  gaps in the positions, which cannot store a changed order; a deferrable unique constraint, which
  cannot be the partial index that exists.
- **Comparing the ids of the lines** instead of `updated_at`: misses a changed price.
- **A version number on the invoice:** one more column for what `updated_at` says.
- **The requirements in a new spec** instead of moving the value of work out: the owner named
  `unbilled-work` as the place for the purge rule.

## UI

n/a. The states are the ones that exist: the error line of the invoice form, the error toast of the
trash, and the menus and selection of the two lists.

## Gate 2

n/a
