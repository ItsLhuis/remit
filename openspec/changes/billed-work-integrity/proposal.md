# billed-work-integrity

## Product position

Remit can lose billed work or charge figures nobody recorded. Four defects, all in the step from
recorded work to an invoice:

- **GAP-153.** Saving a draft deletes its lines and writes them again. Work whose line was removed
  stays marked as invoiced on an invoice that does not charge for it, and nothing brings it back.
- **GAP-152.** An expense can be edited or deleted while it is billed. The invoice then charges one
  amount and the expense shows another.
- **GAP-154.** Billing reads that an invoice is a draft without holding it. A line can land on an
  invoice that is sent at that moment, after the client could read it.
- **GAP-166.** Correcting the note of an old time entry prices it at today's rate.

Whoever bills time or expenses gains: work is billable or on an invoice, never lost between them,
and never charged at figures that changed on the way. It comes now because `issuance-series` freezes
issued invoices, and a wrong link would be frozen with them.

"Today" below is the code at `f64a2ae4`. Paths are under `apps/web/`.

## Decisions

Settled by the owner:

1. Each billed time entry or expense points at the invoice line that bills it. One line may bill
   several.
2. Removing that line from a draft makes its work billable again in the same transaction. Editing
   its text, quantity or price keeps the link.
3. Deleting a draft releases its work too. An issued invoice never releases work.
4. The figures of a time entry or expense cannot change between being read and being billed, and a
   line is never added to an invoice that is no longer a draft.
5. A time entry keeps its rate unless its project, its task or its own rate changes.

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
- The foreign keys were tried on Postgres with temporary tables. Two keys that each empty their own
  column, with a composite key that only checks that line and invoice agree, behave as above. One
  composite key that empties both leaves a dangling line when the invoice is deleted. The result can
  depend on the order in which the keys are created, so the migrated schema gets a test.
- The migration is generated and converts nothing.

#### 2. Lines keep their identity

The form of a draft sends the id of each line it was given. Saving updates those lines, inserts the
new ones and deletes the missing ones, instead of deleting all. An id that is not a line of that
invoice is refused, and the browser never names the work a line bills. A line that is removed and
typed again is a new line, and bills no work.

#### 3. Locks

The order of `database/projectLock.ts` is settings, client, project, task, time entry. Invoice and
expense go in before the time entry:

**settings → client → project → task → invoice → expense → time entry**, by id within a table.

This is the order in which the client erasure and the purge already delete, and a draft has to be
held before anyone can know which work it bills.

- **Billing** always takes the locks of `lockForBilling`; today it skips them when only expenses are
  selected. It then locks the target draft, the expenses and the entries, and only then reads the
  status and the figures.
- **Editing, deleting and restoring an invoice** lock the invoice, then its expenses and entries.
- **Editing and deleting an expense** run in one transaction that locks the client and the project
  the expense is to have, then the expense, and check again that it is not invoiced.
- **The recurring job** creates its invoice, so nobody else can hold it. Its locks stay as they are.

An audit entry that these writes make moves into their transaction, so the write fails when its
entry cannot be written, as time entries do already.

#### 4. The rate of a time entry

`updateTimeEntry` compares the locked entry with what was sent. With the same project, the same task
and the same own rate, the stored rate stays, whatever the task, project, client or instance charge
now. If one of the three changes, the rate is worked out again as today; clearing the own rate is
such a change. An entry that keeps its rate is not refused because of an inherited rate that its
currency cannot hold. The audit entry gives the source of a kept rate as `kept`.

### Every path

**Paths that mark or release work:**

| Path                                                   | Today                                                                                                                                                    | After                                                                                                                                      |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Bill to a new draft (`invoices/billing.ts`)            | Locks the time, not the expenses. Stamps the invoice                                                                                                     | Locks both before pricing. Stamps mark, invoice and line                                                                                   |
| Bill to an existing draft                              | Reads the status without a lock (GAP-154)                                                                                                                | Holds the draft first. Sent or deleted meanwhile: refused with today's message, and nothing is billed                                      |
| Edit a draft (`updateInvoice`)                         | Rewrites all lines; removed work stays invoiced (GAP-153)                                                                                                | Kept lines keep their work, whatever else changes on them, the invoice's currency included. Removed lines release theirs                   |
| Send, mark paid, late fee, payment, credit note        | Do not touch the mark                                                                                                                                    | The same. A credit note releases nothing, because its invoice is issued                                                                    |
| Delete a draft (`softDeleteInvoice`)                   | Work stays invoiced on an invoice in the trash                                                                                                           | Releases all its work, included hours of a retainer too, in the same transaction                                                           |
| Delete an issued invoice                               | Work stays invoiced                                                                                                                                      | The same                                                                                                                                   |
| Restore an issued invoice                              | Nothing to do                                                                                                                                            | The same                                                                                                                                   |
| Restore a deleted draft                                | Nothing to do: the work never left                                                                                                                       | Q1                                                                                                                                         |
| Create by hand or from a proposal                      | Bills no recorded work                                                                                                                                   | The same                                                                                                                                   |
| Recurring invoice, no retainer                         | Bills no recorded work                                                                                                                                   | The same                                                                                                                                   |
| Recurring invoice, retainer (`recurringInvoices/jobs`) | Stamps all unbilled time of the project with the invoice; only the overage has a line, which names no entry                                              | Also stamps the mark. `invoice_line_id` stays empty (Q2). Released hours count for the next run, as all unbilled time does                 |
| Edit or delete invoiced work                           | Refused; an expense only by an unlocked read (GAP-152)                                                                                                   | Refused under the lock, for both                                                                                                           |
| Restore an expense or a time entry                     | Comes back unbilled, because invoiced work cannot be deleted                                                                                             | The same                                                                                                                                   |
| Client erasure (`clients/forget.ts`)                   | Deletes the client's invoices and work. Time on a project that has since moved to another client survives, and becomes billable whatever the invoice was | Releases the work of the client's drafts first. Surviving time of an issued invoice stays invoiced                                         |
| Trash purge (`trash/purge.ts`)                         | Purging any invoice makes its surviving work billable again                                                                                              | A deleted draft holds no work by then. Work of a purged issued invoice stays invoiced, with no invoice to name                             |
| Reset and reseed (`scripts/core/domainData/`)          | Delete invoices and work                                                                                                                                 | The same; the new keys must not stop their delete order                                                                                    |
| Demo seed (`scripts/core/seedDemo/`)                   | Lines name time and expenses that are not marked, may be of another project and do not match the line, so the demo offers invoiced work for billing      | Lines that bill work are planned from that work by `planBillableConversion`, and the work is marked. Some work of each kind stays unbilled |

**Paths that only read the mark.** Each now reads `invoiced_at`, and released work shows up in it as
soon as the release commits:

| Reader                                       | Reads it for                                                         | After                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Time and expense lists                       | Badge, filter, unbilled totals, which rows can be selected or edited | No other change. Saving, deleting or restoring an invoice also refreshes these pages                    |
| Expense CSV                                  | The "Invoiced" column                                                | No other change                                                                                         |
| Billing sheet                                | Plans the selection; keys a preview row by its source                | A planned line lists all the work it bills                                                              |
| Dashboard                                    | "Ready to invoice"                                                   | No other change                                                                                         |
| Reports                                      | Nothing: time and expense reports count all work                     | None. Moving a line never moves a report of time or expenses                                            |
| API v1 and MCP                               | `invoiceId`, and the `invoiced` filter                               | The filter reads the mark; for the answer see Q4                                                        |
| Data export                                  | `invoicedInId`, and the two source columns of `line_items`           | Exports the mark and the line of each entry and expense; the source columns go. The data classes follow |
| Public invoice, portal, PDF, email, webhooks | Nothing                                                              | None. Saving or deleting a draft sends the events it sends today                                        |

The audit entries of a saved or deleted draft also give how many time entries and expenses it
released.

#### 5. Proof

Interleaved transactions on real Postgres, with `holdTransaction` and `waitForBlockedConnections`
(`tests/integration/heldTransactions.ts`), as the time entry races are proved. Each pair runs in
both orders, and no order may end in a deadlock:

- editing, and deleting, an expense against billing it, in a selection with time and one without;
- adding work to a draft against sending it, deleting it, and saving it with a line removed;
- deleting a draft against sending it;
- two billings of one expense;
- editing a time entry against the removal of the line that bills it;
- restoring a draft against billing its released work (Q1);
- the client erasure against saving and deleting a draft.

The existing races of time entries, erasure and purge must still pass unchanged.

### Out

- Splitting a time entry, or billing a part of it.
- A way to release the work of an issued invoice. A credit note corrects the charge, and work to
  charge again is logged again.
- Showing on screen which work a line bills.
- Repricing time in bulk. An own rate on the entry does it one by one.
- Frozen issued invoices (`issuance-series`).
- Converting data: development databases are recreated and reseeded.
- What was found on the way, registered as gaps: GAP-203, GAP-204 and GAP-205.

## Capabilities touched

- `unbilled-work` (`openspec/specs/unbilled-work/spec.md`)
- `currency-inheritance` (`openspec/specs/currency-inheritance/spec.md`)

`docs/architecture/ARCHITECTURE.md` (the billed link) and `.agents/rules/database.md` (the lock
order) change with them.

## Spec impact

- Added, in `unbilled-work`:
  - "Billed work names the line that bills it"
  - "Work taken off a draft is billable again", with the restore of Q1
  - "An issued invoice keeps its work", purge and erasure included
  - "Work is only added to a draft"
- Modified:
  - `unbilled-work` "Invoiced time does not change" becomes "Invoiced work does not change" and
    covers expenses.
  - `currency-inheritance` "An inherited rate keeps its number" says when an edit works the rate out
    again; "How it works" follows.
- Removed: the known limits GAP-152, GAP-153 and GAP-154 of `unbilled-work`, and GAP-166 of
  `currency-inheritance`.
- Unchanged behaviour that must survive: how work is valued, grouped, rounded and priced; the lines
  the billing sheet previews; what a retainer includes and charges; nothing of a selection is billed
  when part of it was billed elsewhere; a running timer is never invoiced; the number of a deleted
  draft is not used again; the totals of a draft after a save; the erasure still succeeds while the
  client's records are in use.

## Open questions

**Q1. What does restoring a deleted draft do about its work?** The draft comes back with its lines,
but its work was released, and may since have been billed elsewhere, edited or deleted.

- **Recommended: take the work back when all of it is untouched, otherwise refuse the restore.** The
  user sees: "Work on this invoice was billed or changed after it was deleted. Bill it again
  instead". The draft stays in the trash. This undoes a deletion made by mistake, which is what the
  trash is for, and never bills twice. The cost is that the deleted draft has to remember which work
  each line billed and at what figures, which needs storage that `design.md` settles.
- Never restore a draft that billed work. Simpler, but a deletion by mistake loses the edited lines.
- Restore the lines with no work behind them. No storage, but the same work can be charged twice.

**Q2. What does removing the overage line of a retainer release?** The line charges the hours beyond
the pool at the schedule's own rate. No entry is exactly those hours, and one can lie on both sides
of the limit.

- **Recommended: nothing.** All hours of the run belong to the invoice and to no line. Removing the
  line waives the overage, and deleting the draft releases all the hours.
- Link the entries beyond the pool to the line. Removing it would return them, but the next run
  would count them against the next pool, and the entry on the limit is wrong either way. This is
  the literal reading of decision 1, so it is the owner's to rule out.

**Q3. What happens when a draft gained or lost lines while its form was open?** Someone bills work
to a draft that another tab is editing. Saving that tab does not mention the new line, which looks
like removing it, and would release work the user never saw.

- **Recommended: refuse the save.** The user sees: "This invoice changed while you were editing it.
  Reload it and try again". The form sends the ids of the lines it was opened with, and the save is
  refused when the draft holds others.
- Keep the lines the form did not know. Nothing is lost, but the total saved is not the one on
  screen.

**Q4. How does the API show work whose issued invoice was purged?** `invoiceId` is null, which reads
as unbilled, while the `invoiced` filter finds it as invoiced.

- **Recommended: add `invoiced`, true or false, to time entries and expenses** in API v1 and MCP. An
  integration that bills by `invoiceId` alone would otherwise charge again.
- Leave the answer as it is and describe the case in the documentation.

**Q5. Does the screen say that removing a line or deleting a draft releases work?**

- **Recommended: not in this change.** The lists show it at once, and nothing is lost. The only new
  text is the two messages of Q1 and Q3, in the places where those forms show errors today, so no
  design is needed.
- Add a sentence to the delete dialog and to the line. That is a design decision and stops at the
  design gate.

## Gate 1

pending
