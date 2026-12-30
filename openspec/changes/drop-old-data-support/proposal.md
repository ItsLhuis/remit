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
    comments that name format 2 go (`archive/README.md`, `header.ts`, `anchorSources.ts`,
    `verifyAnchors.ts`, `docs/operations/RESTORE.md`, `audit-verification` spec). Format 3's null
    checkpoint stays (K3).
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
  - **N1** Readers of invoices, proposals, contracts, credit notes, the dashboard and the reports
    stop finding the client through the project (`getProjectClientId`, the `projectClients` aliases,
    the coalesced client columns, the `?? parent.clientId` fallbacks):
    `chk_*_project_requires_client` and `0002` already make the row carry its project's client. Any
    other feature found with the same pattern while implementing is included. The erasure of a
    client and its data export have it too. In the export this adds what was missing: a client's
    proposals that have no project, with their lines, activity and email logs.
  - **N2** The currency fallbacks on NOT NULL columns (invoices, proposals, recurring invoices,
    expenses) and the `defaultCurrency` parameters that only feed them go.
  - **N3** The dashboard types lead statuses and cadences as their enums; the unknown-value
    tolerance and its test go.
  - **N4** The template editor's dead overlap path (`"overlap"` handling, `blocksOverlap` message,
    `resolveResize` and helpers) and its tests go.
  - **N5** The documents-email reader reads the attachment from the private `documents` bucket,
    where every document PDF is written, with no `public` fallback.
  - **D1** `templates.is_system` goes, with a generated migration, and everything that reads it: the
    rename lock, the delete refusal, the badge, the origin filter and the custom/system summary
    count. Nothing writes it, so every template is a custom one and these controls can never show
    anything. The owner approved removing them without a mockup.
  - **D3** `remit:seed-demo` stores no `expired` contract: it seeds a `sent` contract whose
    effective window has closed, which the app reads as expired. The comment that names a scheduled
    job which does not exist says what the code does. The stored status itself stays for
    `derive-contract-expiry`.
  - **D4** `features/invoices/mutationContext.ts` stops re-exporting three names from
    `invoiceWrites.ts`; their importers take them from where they live.
  - **GAP-186** A missing merge value keeps printing blank; the `mergeFields.ts` comment that says
    it shows its raw token is corrected.
  - Further findings of the same kind met while implementing, under the same proof: no current
    writer, seed, factory or fixture produces the data.
- Out:
  - **F4 and F5**: migrations `0015` and `0011`, the `audit.log.reshaped` event and the replay
    tests. Their instructions are in the `migration-squash` backlog entry, including the
    `audit_logs` guards and the live catalog check that must survive.
  - **K1 to K11** and the second pass's keep list: they stay, unchanged in behaviour.
  - The other bugs the audit found: GAP-183 (`small-money-fixes`), GAP-184
    (`derive-contract-expiry`), GAP-185 and GAP-187 (`small-list-fixes`).
  - **D2**: `clients.currency` becoming NOT NULL is `require-client-currency`.

## Capabilities touched

- `audit-actors` (`openspec/specs/audit-actors/spec.md`)
- `audit-sealing` (`openspec/specs/audit-sealing/spec.md`)
- `audit-verification` (`openspec/specs/audit-verification/spec.md`)
- Templates, backups and restore, the MCP settings page, the dashboard and the demo seed have no
  capability spec yet; their behaviour is stated in the code,
  `apps/web/scripts/core/archive/README.md` and `docs/operations/`.

No design document: each removal stands alone, the three specs change only in wording, and the one
UI change removes controls the owner approved removing, so there is no Gate 2.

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

None. The owner answered D1 to D4 at Gate 1, and the answers are in the scope above.

## Gate 1

approved
