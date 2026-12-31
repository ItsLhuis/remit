# drop-old-data-support — tasks

Each task is one commit whose body contains `Change: drop-old-data-support, task <n>`. Tick the box
in the same commit. A ticked box is a claim; `next-step` checks it against `git log`.

Every task starts by proving again, in the current code, that no writer, seed, factory or fixture
produces the data it stops supporting (tests that build the old shape by hand to test the support
itself do not count), and says how in its report. If something does produce it, the task stops.
Migrations `0011` and `0015`, the `audit.log.reshaped` event and the replay tests are not touched.
Integration tests use the test services only (`docker-compose.test.yml`).

- [x] 1. Read only today's template blocks (F1)
  - Do: in `apps/web/features/templates/`, cut `storedBlockSchemas.ts` and
    `services/normalizeBlocks.ts` to the block types and the absolute layout `blocksSchema` writes.
    The flow and legacy generations, the `heading`, `divider`, `spacer`, `box`, `header`, `footer`,
    `notes`, `terms`, `business_info`, `client_info`, `line_items`, `totals`, `payment_info` and
    `signature` types, `frame` rectangles, `slot`/`row`/`column` and `spacerContentSchema` go, with
    their tests (`normalizeBlocksLegacy.test.ts` and the cases in `normalizeBlocks.test.ts` and
    `__tests__/mutations.integration.test.ts`). Keep quantize, clamp, rotation folding, group
    normalization, the depth limit and the empty canvas for JSON that does not parse. Restate the
    comments in `storedBlockSchemas.ts`, `templateEditorData.ts` and `services/blocks.ts` in the
    present.
  - Done when: a stored block of a removed type or without an absolute layout does not parse, and
    every block the strict schema writes opens exactly as before.
  - Verify: `pnpm exec vitest run apps/web/features/templates` and the templates integration tests
- [x] 2. Remove the template editor's overlap path (N4)
  - Do: remove the `"overlap"` reason, its case in `templates/mutations.ts`, the `blocksOverlap`
    message, and `resolveResize` with the helpers and types only it uses in
    `services/canvasLayout.ts`, with their tests.
  - Done when: no code names an overlap refusal, and `validateLayout` still refuses what it refused.
  - Verify: `pnpm exec vitest run apps/web/features/templates` and `pnpm typecheck`
- [x] 3. Drop `templates.is_system` and its controls (D1)
  - Do: remove the column from `database/schema/templates.ts` and generate the migration with
    `pnpm database:generate`. Remove the rename lock, the delete refusal, the badges, the origin
    filter and its URL parameter, the custom/system summary count and breakdown, their messages, the
    `dataClasses/templates.ts` and `exportInstanceTables.ts` entries and the tests of those
    behaviours. Every template can be renamed and deleted under the rules a custom one has today.
  - Done when: nothing in `apps/` outside the migrations names `isSystem`, `is_system` or a template
    origin, and the list, its other filters and its summary work.
  - Verify: `pnpm typecheck`, `pnpm exec vitest run apps/web/features/templates apps/web/database`
    and, after `pnpm database:test:migrate`, the templates and data export integration tests
- [x] 4. Restore only backup archive format 3 (F2)
  - Do: make 3 the only entry of `SUPPORTED_ARCHIVE_VERSIONS` and one strict manifest object in
    `apps/web/scripts/core/restore/manifestSchema.ts`. Remove the format 2 test, its branch in
    `buildArchive` and the text that names format 2 in `archive/header.ts`, `archive/README.md`,
    `auditChain/anchorSources.ts`, `features/auditChain/services/verifyAnchors.ts`,
    `backup/__tests__/objectPlan.test.ts`, `docs/operations/RESTORE.md` and the `audit-verification`
    spec. A format 3 archive with a null checkpoint keeps restoring unanchored.
  - Done when: a format 2 archive is refused as unsupported before anything is applied, proved by a
    test, and a format 3 archive restores as before.
  - Verify: `pnpm exec vitest run apps/web/scripts/core apps/web/features/auditChain`
- [x] 5. Drop restore's skip for a database without `audit_logs` (F9)
  - Do: remove `auditLogsTableExists` and its branch in
    `apps/web/scripts/core/restore/auditTrail.ts`.
  - Done when: the pre-restore trail is replayed with no table check, and the restore tests pass.
  - Verify: the restore unit and integration tests
- [x] 6. Name a tool call's token only by its actor (F3)
  - Do: in `apps/web/features/settings/mcp/queries.ts` join `api_tokens` on the `api_token` actor
    only. Remove the test of the metadata branch, the `apiTokenId` assertion in
    `mcp/__tests__/mcpExposure.integration.test.ts`, and the sentence and scenario of the
    `audit-actors` requirement "An assistant's tool call names the token that made it".
  - Done when: a tool call shows under its actor's token, and no reader looks for
    `metadata.apiTokenId`.
  - Verify: the settings/mcp and mcp integration tests, `pnpm exec vitest run tests/docs`
- [x] 7. Read the client of an invoice and a proposal from the document (N1)
  - Do: remove `getProjectClientId`, the `projectClients` aliases, joins, coalesces, second filter
    queries and `?? parent.clientId` fallbacks in `apps/web/features/invoices/` and
    `apps/web/features/proposals/`, and restate the comments and test titles that describe a
    document with a project and no client.
  - Done when: both features read `client_id` only, and the lists, their search, client filter and
    sort, the documents and the emails show the same client as before.
  - Verify: the invoices and proposals unit and integration tests
- [x] 8. Read the client of the other documents and reports from the row (N1)
  - Do: the same in `apps/web/features/contracts/`, `creditNotes/`, `dashboard/` and `reports/`, and
    in any other reader with the pattern. Joins that need the project for another reason stay.
  - Done when: no reader looks for a row's client through its project where the database guarantees
    the row carries it.
  - Verify: the unit and integration tests of the four features
- [x] 9. Drop the currency fallbacks on required columns (N2)
  - Do: use `row.currency` in the invoice, proposal, recurring invoice and expense readers, and
    remove the `defaultCurrency` parameters, arguments and reads that only fed the fallback,
    `features/api/resources.ts` included. `clients.currency` stays as it is.
  - Done when: no reader replaces the currency of a column that is NOT NULL.
  - Verify: `pnpm typecheck` and the tests of those features and of `features/api`
- [x] 10. Type the dashboard's lead statuses and cadences as their enums (N3)
  - Do: type `LeadStatusCount.status` and the upcoming schedule's `cadence` as their enum values,
    and remove `toCadenceKey`, `String(row.cadence)` and the test of an unknown status.
  - Done when: an unknown value is a type error, not a fallback.
  - Verify: `pnpm typecheck` and `pnpm exec vitest run apps/web/features/dashboard`
- [x] 11. Read an emailed document from the documents bucket (N5)
  - Do: in `apps/web/features/email/documentEmail.ts` read the attachment from its own bucket with
    no `public` fallback. A PDF that cannot be read still sends the email without it.
  - Done when: a test proves the bucket the attachment is read from.
  - Verify: the email unit and integration tests
- [x] 12. Import the invoice write helpers from where they live (D4)
  - Do: remove the re-export in `apps/web/features/invoices/mutationContext.ts`, point its importers
    at `invoiceWrites.ts`, and restate the comment in `invoiceWrites.ts`.
  - Done when: `mutationContext.ts` re-exports nothing.
  - Verify: `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run apps/web/features/invoices`
- [x] 13. Seed contracts the app can read (B1, D3)
  - Do: in `apps/web/scripts/core/seedDemo/` write contract blocks as today's `text` blocks with
    absolute layouts, and seed the expired contract as `sent` with an effective window that has
    closed. Add tests that parse every seeded contract's blocks with `blocksSchema`, and that no
    stored status is `expired` while one contract displays as expired. Restate the comment in
    `contracts/services/canTransitionContractStatus.ts`; the transition itself stays.
  - Done when: every seeded contract shows its content, and the seed still covers the expired state.
  - Verify: the seedDemo unit and integration tests
- [x] 14. Explain the upgrade's key step as a repair (F7)
  - Do: restate the reason of step 3 in `scripts/host/upgrade.sh`, its comment in
    `scripts/host/__tests__/upgrade.test.ts`, `docs/operations/UPGRADE.md`,
    `docs/deploy/coolify-and-dokploy.md` and the `audit-sealing` scenario. The step's behaviour does
    not change.
  - Done when: nothing speaks of upgrading onto the release that adds the key, and the script does
    what it did.
  - Verify: `pnpm exec vitest run scripts/host tests/docs`
- [x] 15. State the present reason in comments and test names (F8, N7, GAP-186)
  - Do: restate the comments and test names that justify current code by older rows, builds or
    models: in templates (`schemas.ts`, `styleCss.ts`, `useTemplateEditor.ts`, `LayoutSection.tsx`,
    `mergeFields.ts`, `reparent.ts`, the gestures, mergeVariables and write-path tests),
    `database/schema/uploads.ts`, `lib/storage/s3.ts`, recurring invoices, data export, reports,
    webhooks (`deliveryPolicy.ts`), payments, the API response schemas, the activity log and trash
    tests, `contracts/mutations.ts` on the revocable token, and the dashboard and expense receipt
    components. Leave the text that explains migrations `0011` and `0015`.
  - Done when: no comment or test name outside those migrations' text explains current code by data
    or builds from before the first release, and no behaviour changed.
  - Verify: `pnpm lint`, `pnpm typecheck` and the tests of the files touched
- [x] 16. Empty the changelog until the first release (F6)
  - Do: remove every entry and subheading under `## [Unreleased]` in `CHANGELOG.md`, keeping the
    heading, the preamble, the vocabulary and "History before this file". State in owner decision 2
    of `AGENTS.md` that the changelog gets no entries until the first release, whose entry is
    written then from the specs. Align any guidance that says otherwise. The gate and the
    `pnpm version:*` commands do not change.
  - Done when: the section is empty, and `AGENTS.md` says when it gets its first entry.
  - Verify: `pnpm exec vitest run tests/docs scripts/core/release`
- [x] 17. Say when GAP-110 is real (F10)
  - Do: reword GAP-110 in `openspec/backlog.md`: it is void if the `auth_method` stamp lands before
    the first release, because development sessions go with their database, and real only if it
    lands after.
  - Done when: the row says so and keeps its owner.
  - Verify: `pnpm exec vitest run tests/docs`
- [ ] 18. Say in comments that a document always has a client (N1)
  - Do: restate the comments that describe an invoice, a proposal or a contract as having a project
    or a client: `invoices/mutationContext.ts`, `creditNotes/mutationContext.ts`,
    `invoices/publicQueries.ts`, `invoices/overviewQueries.ts`, `InvoiceDetailPage.tsx`,
    `proposals/types.ts` and any other. The client is always there and the project is optional. Drop
    the comparisons with the proposal overview in `invoices/overviewQueries.ts` and
    `contracts/queries.ts`, which it does not match.
  - Done when: no comment says such a document may have a project and no client, and no behaviour
    changed.
  - Verify: `pnpm lint`, `pnpm typecheck` and the unit tests of the files touched
