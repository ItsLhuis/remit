# drop-old-data-support

## Product position

Remit has never been released, and owner decision 2 says that until the first release a change is
made the way it should be from the start, with no data conversion, backwards compatibility or
upgrade note. The code still carries support for data, archives and versions that no release ever
produced: three older template block models, a backup archive format no release wrote, a reader
fallback for audit entries from before December, fallbacks for column values the database refuses,
upgrade text for an upgrade nobody can make, and a changelog written as if a previous release
existed. Each costs reading time, tests and wrong reasoning in comments, and some of it is subtly
wrong when it fires. This change removes it before the first release fixes it in place.

The source is a read-only audit of the codebase: a first pass at `220dd50e` and a second that read
every feature folder, every spec and the host scripts in full. The finding ids below (F1, F2, and so
on) are that audit's, and each is described where it is used, so they read on their own.

## Scope

- In:
  - **F1** Template blocks: the stored-block schema and `normalizeBlocks` read only today's block
    types and absolute layouts. The flow and legacy generations, the legacy block types (`heading`,
    `divider`, `spacer`, `box`, `header`, `footer`, `notes`, `terms` and the six structured types),
    the `frame` rectangle, `slot`/`row`/`column`, `spacerContentSchema` and their tests go. The
    absolute path's quantize and clamp stay.
  - **F2** Backup archive format 2: restore reads format 3 only; the format 2 test and the docs and
    comments that name format 2 go (`archive/README.md`, `header.ts`, `verifyAnchors.ts:24-25`,
    `audit-verification` spec). Format 3's null checkpoint stays (K3).
  - **F3** The MCP settings page joins a tool call's token only through its `api_token` actor; the
    `metadata.apiTokenId` branch, its test, the `mcpExposure` assertion about it and the
    `audit-actors` spec text and scenario that require it go (N6).
  - **F7** `scripts/host/upgrade.sh` step 3 stays as an idempotent repair of the key, its owner and
    mode, and the audit directory; the "upgrading onto the release that adds the key" reasons go
    from the script, `upgrade.test.ts`, `UPGRADE.md`, `coolify-and-dokploy.md` and the
    `audit-sealing` scenario, which is reworded as a repair (N6).
  - **F8 and N7** Comments, test names and spec text that justify current code by older rows or
    builds are restated with their present reason; the code under them stays.
  - **F9** Restore's skip for a restored database without `audit_logs` goes.
  - **F10** GAP-110 is reworded: it is void if the `auth_method` stamp lands before the first
    release, and real only if it lands after.
  - **F6** `CHANGELOG.md` keeps its preamble, vocabulary and "History before this file", and its
    Unreleased section is emptied entirely. Owner decision 2 in `AGENTS.md` states that the
    changelog gets no entries until the first release, whose entry is written then from the specs.
    The changelog gate and the `pnpm version:*` commands stay for that day. GAP-169 closes.
  - **B1** `remit:seed-demo` writes contract blocks in today's block shape (`text` blocks with
    absolute layouts), and a seed test parses every seeded contract's blocks with `blocksSchema`.
  - **N1** Invoice and proposal readers stop finding the client through the project
    (`documentData.ts`, `jobs.ts`, `pdfDocument.ts`, the `projectClients` aliases in the overview
    queries, the `?? parent.clientId` fallbacks): `chk_*_project_requires_client` and `0002` already
    make the row carry its project's client. Any other feature found with the same pattern while
    implementing is included.
  - **N2** The currency fallbacks on NOT NULL columns (invoices, proposals, recurring invoices,
    expenses) and the `defaultCurrency` parameters that only feed them go.
  - **N3** The dashboard types lead statuses and cadences as their enums; the unknown-value
    tolerance and its test go.
  - **N4** The template editor's dead overlap path (`"overlap"` handling, `blocksOverlap` message,
    `resolveResize` and helpers) and its tests go.
  - **N5** The documents-email reader takes the bucket from the upload row with no `public`
    fallback.
  - Further findings of the same kind met while implementing, under the same proof: no current
    writer, seed, factory or fixture produces the data.
- Out:
  - **F4 and F5**: migrations `0015` and `0011`, the `audit.log.reshaped` event and the replay
    tests. Their instructions are in the `migration-squash` backlog entry, including the
    `audit_logs` guards and the live catalog check that must survive.
  - **K1 to K11** and the second pass's keep list: they stay, unchanged in behaviour.
  - The bugs the audit found that are not old-data support: registered as GAP-183 to GAP-187.
  - D1 to D4 below, unless the owner moves them in.

## Capabilities touched

- `audit-actors` (`openspec/specs/audit-actors/spec.md`)
- `audit-sealing` (`openspec/specs/audit-sealing/spec.md`)
- `audit-verification` (`openspec/specs/audit-verification/spec.md`)
- Templates, backups and restore, the MCP settings page, the dashboard and the demo seed have no
  capability spec yet; their behaviour is stated in the code,
  `apps/web/scripts/core/archive/README.md` and `docs/operations/`.

## Spec impact

- Added: none.
- Modified:
  - `audit-actors`: the MCP tool-call requirement no longer reads a token from
    `metadata.apiTokenId`; the scenario "A call recorded before the token was the actor" goes.
  - `audit-sealing`: the scenario "An instance upgrades onto the release that adds the secret"
    becomes a repair scenario: an upgrade creates a missing key and gives an existing one back to
    the worker's user.
  - `audit-verification`: an archive with no checkpoint is a format 3 archive taken before anything
    was sealed; format 2 is no longer named.
- Removed: none.
- Unchanged behaviour that must survive: every template a current writer saves opens and renders
  exactly as before, with the quantize and clamp of absolute layouts; a format 3 archive restores
  and verifies as before, unanchored when its checkpoint is null; MCP tool calls show their token;
  the upgrade script still creates or repairs the key and the audit directory; invoices, proposals,
  expenses and recurring invoices show the same client and currency; restore of an older-schema
  archive, the jsonb validation fallbacks and the rest of K1-K11 behave as today.

## Open questions

1. **D1. `templates.is_system`.** Nothing writes it, yet the rename lock, the delete refusal, the
   "system" origin filter (which can only show zero), the badge and the summary read it.
   Recommended: drop the column and its readers before the first release, in a separate change,
   because it is a schema change with UI behind the design gate.
2. **D2. `clients.currency` is nullable, and null means "follows the default".** No app writer has
   ever stored null; only the test factory leaves it null; `currency-inheritance` and
   `currency-changes` describe the null state. Recommended: make it NOT NULL before the first
   release in a separate change, dropping the fallbacks, the spec text and about eight tests, rather
   than adding a "follow default" choice to the form.
3. **D3. Contracts keep a stored `expired` status that only seed-demo writes**, with an effective
   window still open, under a comment naming a scheduled job that does not exist. Recommended: in
   this change fix the comment and make the seed derive expiry as the app does; register stored
   versus derived expiry as a gap for its own change.
4. **D4. `features/invoices/mutationContext.ts:25-28` re-exports three names from
   `invoiceWrites.ts`** for an import path a refactor replaced; five imports use it. It serves no
   version, only code history. Recommended: remove it in this change and import from
   `invoiceWrites.ts`.

## Gate 1

pending
