# Backlog

The single register of what comes next and of every known gap. `next-step` reads it;
`tests/docs/openspec.test.ts` checks it.

## Next

Ordered; the first entry is next. Each entry is a change name and one line.

1. `drop-old-data-support` - remove everything that supports data or versions from before the first
   release, the Unreleased upgrade notes included.
2. `audit-amount-currency` - every audit entry that holds an amount also records its currency.
3. `billed-work-integrity` - an expense cannot change while it is being billed, removing billed work
   from a draft invoice makes it billable again, and a time entry keeps its rate unless its project,
   task or own rate changes.
4. `require-client-currency` - `clients.currency` becomes NOT NULL, so every client names its own
   currency and following the instance default disappears from the code, the tests and the
   `currency-inheritance` and `currency-changes` specs.
5. `small-money-fixes` - retainers take fractions of an hour, amount hints follow the currency, a
   client billed only in other currencies is not shown as inactive, a zero discount has no minus
   sign, an empty discount value says why Save is disabled, a new document takes the currency of its
   project, then of its client, then the default, and the mark-paid dialog shows the outstanding
   balance it records.
6. `derive-contract-expiry` - the stored `expired` contract status and its transition go, expiry is
   only derived from the effective dates, and the contracts status filter matches the status the
   list shows.
7. `small-list-fixes` - the sort of a project's invoice and proposal tables works, a list with an
   amount filter opens on the page asked for, a running time entry can be deleted from its row menu,
   a duplicate value shows its own message, and, each verified first because no one has confirmed
   it, the SMTP form's first-time port and secure pairing, the second conversion of a lead and the
   position of a moved task are corrected.
8. `complete-agent-rules` - the rules say from when a breaking API change needs `/api/v2`, name the
   test helpers for stored amounts and interleaved transactions, and require named columns in reads
   of `settings` and `clients`.
9. `legal-entities` - entities with settings split from the singleton, `entity_id` with composite
   keys that include the future partition key, a mandatory entity predicate (X1, R9-4, C7-9).
10. `parties` - parties, roles, contact points, addresses, tax identifiers, party accounts and
    relationships replace clients, contacts and leads, with deals on pipelines (D4, R2-1 to R2-3,
    R2-10 steps 1-7).
11. `issuance-series` - series per entity and document type, numbers claimed at issuance, immutable
    issued snapshots behind triggers no migration may disable (D6, R5-2, R12-10).
12. `ledger-books` - first ledger schema: accounts, roles, journals, entries and lines carrying the
    book column, with `ledger_books` primary, tax and IFRS (D2, R7-1, R7-Q4).
13. `audit-chain-hardening` - key retirement on rotation, every rotated key kept across a restore,
    an atomic `rotate-key` that works on a read-only key mount, anchor-line ordering across dropped
    connections, fork lines across anchor sources, an operator-set stall threshold, recovery from a
    restore stopped by an unverified chain, and archive manifests signed whole, content digests
    included, with the audit key. Restore must then refuse unsigned manifests and unknown keys
    unless the operator explicitly overrides, or a holder of the encryption key could strip the
    signature or sign with a key of their own. The proposal settles how a move to a new host works.
14. `rename-minor-units` - rename `*Cents` identifiers and `*_cents` columns, which hold ISO 4217
    minor units and not always cents, before the baseline fixes the names.
15. `migration-squash` - fresh baseline after every one-way door, hand-written schema SQL appended
    unchanged, data corrections dropped, CI schema-equivalence check, every database rebuilt;
    scheduled by the owner (D11, R12-9, C12-4). It drops `0011_settle_credited_invoices.sql` and
    `0015_reshape_audit_logs.sql`, the `audit.log.reshaped` event (`apps/web/lib/audit/events.ts`),
    the replay tests `apps/web/lib/audit/__tests__/contractMigration.integration.test.ts`,
    `auditLogsCatalog.ts` and `apps/web/database/__tests__/auditLogsExpand.integration.test.ts`, and
    the text that explains the reshape (`audit-trail` requirement "Entries written before the
    principal shape are mapped once" and D3, `.agents/rules/database.md`, the `invoices/schemas.ts`,
    `dataClasses/auditLogs.ts`, `paymentSettlement.ts` and `0018` comments). The UPDATE, DELETE and
    TRUNCATE guards of `audit_logs`, which only `0015` creates on today's table, must survive in the
    baseline's guard SQL with a test against the migrated schema; the check that the live
    `audit_logs` catalog equals the Drizzle snapshot moves to a schema test; and every scenario of
    the `audit-trail` requirement "The audit log is ordered and cannot be rewritten" keeps a
    live-schema test before `contractMigration.integration.test.ts` goes. A restore of a pre-squash
    archive is then refused as an unknown schema, which is right only before the first release.
16. `spike-pdf-rendering` - P1 Chromium plus an in-worker conformance step against P2 Gotenberg 9 on
    real templates, scored by veraPDF for PDF/A-3 and PDF/UA-1 (FR5, R4-8, R4-Q8).
17. `spike-fiscal-issuer` - provider-neutral fiscal-issuer adapter with InvoiceXpress as its first
    instance: pending issue, idempotency, provider number, ATCUD, QR and PDF (D13, N4, R14-1,
    R14-2).
18. `scope-text-amendments` - apply the accepted text amendments to rules, AGENTS.md and the
    architecture docs: C5-1, C5-2, C5-5, C6-1, C6-3, C6-6, C7-1, C7-3, C7-4, C11-1, C11-2, C12-1,
    C12-2, C12-7, C4-2, C4-5, C3-6, the Group 1 and 4 repo conflicts, D1's meaning of instance on
    shared fleet services (C9-1, FR3), the bulk email stream rule (C10-4, R10-5), the 7.8 EAA text
    (C13-2), the MFA policy wording (C9-2 to C9-4, R9-3) and the licence (AGPL-3.0, MIT for
    `packages/sdk`) in the docs.
19. `country-neutrality-check` - CI fails on a country code or country rule in `packages/core` (N2).
20. `contract-signing-sessions` - one link per signer, emailed code, document hash and consent
    version on the signature row, replacing the shared signing link (R4-3, R4-Q1).
21. `migration-discipline` - expand and contract, `lock_timeout`, a lint on generated SQL and
    concurrent index builds, written into the database rule (R13-6).
22. `accessibility-gate` - axe in Playwright on every route and dialog state, keyboard E2E for
    primary flows, the current findings fixed, the house standard of WCAG 2.2 AA plus 2.4.13 Focus
    Appearance and 44 px mobile targets through the design gate (R13-3, R13-Q4).
23. `job-queues` - pg-boss on Postgres, the queue `spike-job-queue` chose (BullMQ on its Postgres
    backend recorded as the fallback only), with Redis removed from the default instance, a queue
    per workload class, per-queue concurrency, fairness groups and one explicit pool size per
    process (D12, R13-7, R13-8).
24. `command-layer-outbox` - one typed command registry behind app, API and jobs, each command
    writing its outbox rows and idempotency record in its own transaction (D7, R11-1, R11-2, R11-4).
25. `observability-tracing` - W3C trace context through requests, jobs and outbox rows, trace ids in
    logs, OTLP export off by default, Prometheus kept, example alerts and dashboard documented, no
    bundled observability stack (8.4, R13-9, R13-Q8).
26. `authorization-catalog` - code-defined permission catalog, custom roles, scoped assignments with
    `can()` and its SQL twin, separation of duties as data (D3, R9-2, R9-3, C6-5).
27. `mfa-policy` - MFA policy layer, passkeys as a factor, step-up on flagged permissions, SSO trust
    (Group 5 MFA policy, R9-5).
28. `enterprise-sso` - OIDC and SAML single sign-on and SCIM provisioning with group-to-role
    projection on the workforce instance, managed only by administrators at instance level (R9-1,
    R9-8, FR4).
29. `approval-engine` - one approval engine with levels, thresholds, delegation and different
    principals per level (R6-14, R6-Q7).
30. `tax-engine` - tax regimes, codes, dated rates, exemption reasons and determination rules as
    pack data, withholding and cash-basis VAT, the generic baseline pack (4.5, N1, R8 R-3, R-5 to
    R-7).
31. `fx-rates` - insert-only rate table, opt-in ECB source, manual override with reason, FX snapshot
    at issuance (R8 R-4).
32. `document-model` - document types with typed links, line tables per document type and a typed
    template registry replacing the enum (R5-1, C6-7, R4-10).
33. `invoice-corrections` - credit and debit notes, late fees and interest as separate documents,
    cancellation only where a pack allows (D6, R5-3, R5-Q11).
34. `ledger-posting` - posting rules as versioned data inside the issuing command, generic chart,
    opening balances, periods, locks and close, the statutory-books setting (R7-2 to R7-4, R7-Q3).
35. `payments-allocation` - provider-neutral payment layer, allocation across invoices, customer
    credit, refunds, disputes and payouts (R5-9 to R5-12, R5-Q2, R5-Q3).
36. `en16931-peppol-base` - issued snapshot satisfying EN 16931 with UBL and CII serializers, the
    first curated pack (N3, R8 R-8).
37. `fiscal-issuer-portugal` - production O2 issuance for Portuguese entities and the PT pack data
    (D13, R14-2, R14-3, R4-Q14).
38. `party-erasure-retention` - pseudonymizing erasure replacing the hard delete, retention rules
    and profiles without the 3650-day cap, legal holds (D8, R12-2 to R12-4, R14-5).
39. `restore-guard` - after a restore close every series, re-enter in recovery series, replay
    erasures and count restores (8.3, R14-4, R12-6).
40. `i18n-json-catalogs` - catalogs as i18next JSON with ICU in `packages/i18n`, types generated
    from the source locale, Weblate-ready; English and European Portuguese first, then French,
    German and Spanish, plus one right-to-left language through the design gate (7.7, R13-11,
    R13-Q7).
41. `intake-submissions` - X2 intake endpoints with unconfirmed records and the X2 rule in the
    security and routes rules (X2, R2-7).
42. `party-dedup-consent` - duplicate queue and merge, consent per person and purpose, suppression
    per address, tax-ID validation through VIES (R2-4, R2-5, R2-Q6).
43. `notifications-engine` - notification catalog, layered preferences, per-user read state,
    delivery from the outbox, localised at delivery (6.5, R10-9 to R10-11).
44. `outbound-email-streams` - Remit-owned message ids and threads, separate transactional and bulk
    streams, one suppression list (R10-5).
45. `projects-time` - projects without a client, members, `own` and `project` scopes, non-project
    time, two durations, cost rates and rounding (R3-16 steps 1-2, R3-Q1, R3-Q2, R3-Q7).
46. `business-calendar` - one working-time service with work schedules and holidays as data (R3-15).
47. `timesheets` - timesheets per person and week with approval steps, lock with grace and adjusting
    entries (R3-6, R3-Q5, R3-Q6).
48. `calendar-model` - iCalendar-compatible events, invitations and ICS feeds in and out, with the
    money-and-dates rule amended (R3-12, R3-13 K1-K3, C3-5).
49. `booking-pages` - booking pages on intake, slot holds, a per-host lock, emailed-code manage
    links (R3-14, R3-Q10, R3-Q11).
50. `catalog-pricing` - products, bundles and kits, variants, UoM, price lists with most-specific
    rules and snapshots (2.1, R5-6, C6-6).
51. `block-editor` - one block schema and registry with per-surface allowlists (R10-7).
52. `proposal-revisions` - immutable revisions sharing the number, option groups and recorded
    selection (R4-1, R4-Q4, R4-Q5).
53. `signature-requests` - several signers, order, reminders, expiry, counter-signature, evidence
    log, assurance A1-A6 and sealing (R4-2, R4-4, R4-5, R4-7, C4-6, C4-7).
54. `pdf-conformance` - the spike's renderer with conformance stage, pagination, fonts per locale
    and veraPDF in CI (R4-8, R4-9, R4-Q9, R4-Q10).
55. `sales-orders` - orders with versions, fulfilment, returns, deposits and progress billing (R5-4,
    R5-5).
56. `subscriptions` - plans with versions, proration, billed periods, usage metering and revenue
    schedules (R5-7, R5-8, R5-Q4, R5-Q5).
57. `dunning` - dunning policies as data with reminders by default (R5-13, R5-Q11).
58. `sepa-files` - pain.001 and pain.008 with mandates held encrypted for own-bank collection
    (R5-14, C5-1, R5-Q7).
59. `bank-reconciliation` - bank accounts, camt.053/052/054, CSV, OFX, MT940 and BAI2 import,
    reconciliation engine (R7-9, R7-11, C7-3).
60. `chart-packs-year-end` - chart packs PT SNC and generic then FR, DE, ES, the year-end pack
    (R7-5, R7-6, R7-Q7).
61. `procurement` - purchase requests and orders, receipts, vendor bills frozen at posting, matching
    and holds, payables (R6-1 to R6-5).
62. `expenses` - expense items as the unit of approval, mileage and per-diem packs, opt-in OCR (R6-6
    to R6-8).
63. `inventory` - insert-only stock moves, valuation layer, reservations, lots and serials, reorder
    rules, kits (R6-9 to R6-12, R6-16).
64. `file-library` - document library on per-type link tables, grants with expiry, malware scanning
    state machine (6.1, R10-2, R10-3).
65. `inbound-email` - one inbound pipeline with aliases per consumer and verified provider
    signatures (X4, R10-4).
66. `portal-accounts` - external principals, access rows and assurance tiers for client and supplier
    portals (D5, R10-1, R6-15).
67. `hosted-checkout` - catalog and checkout with webhook-confirmed completion in a separate process
    (2.4, R5-16, C5-2).
68. `support-ticketing` - tickets, queues, SLAs on the business calendar, ticket time drawn from
    retainers (6.4, R10-6, R10-8).
69. `knowledge-base` - internal wiki and public help center on the block editor (6.2).
70. `marketing-campaigns` - segments, campaigns and sequences on the party model and the bulk stream
    (6.6, R2-8).
71. `public-api-v2` - OAuth provider, scope grammar, cursor pagination, deprecation headers, OpenAPI
    (R11-5, R11-6, C11-5).
72. `webhooks-v2` - outbox-driven webhooks with a 27-hour retry schedule and subscription API
    (R11-7, R11-Q3).
73. `mcp-write-tools` - MCP tools generated from commands, tier 3 off and confirmed per call
    (R11-Q6).
74. `custom-fields` - typed custom fields with data classes and custom objects (R11-9).
75. `search-read-model` - one permission-filtered Postgres search read model and command palette
    (7.3, R11-10).
76. `reporting-bi` - saved and scheduled reports, the privileged `reporting` schema and Parquet
    (7.2, R11-11, C11-1).
77. `import-export` - importers with dry run and batch undo, versioned export schema, round-trip CI
    test (R11-12, R12-7, R1-5, R1-6, R12-Q9).
78. `workflows` - declarative workflows as service principals with versions and waitpoints (7.1,
    R11-8).
79. `dsr-workflow` - data-subject request cases with deadlines and subject packages, GDPR and UK
    first (R12-5, R12-Q10).
80. `ai-assistance` - AI adapter with data-class gate, proposals only and an `ai_calls` log (7.10,
    R11-13, C11-4).
81. `people-leave` - people as party roles with employments and a leave ledger with privacy layers
    (R3-8, R3-9).
82. `capacity` - work schedules, allocations, tentative states and a daily read model (R3-7).
83. `project-planning` - dependencies, milestones, recurrence, templates and timeline (R3-2, R3-3).
84. `calendar-provider-sync` - CalDAV, Google and Microsoft sync with setup guides (X3, R3-13
    K4-K6).
85. `payroll-export` - generic payroll export with mapping and journal import (5.2, R3-11).
86. `recruitment` - openings, applications on the pipeline engine, scorecards and offers (R3-10,
    R2-9).
87. `performance-reviews` - reviews and goals (5.1).
88. `fixed-assets` - asset register per book with schedules, disposals and revaluation (4.3, R7-12).
89. `budgets-forecast` - versioned budgets, controls at approval points and cash-flow forecast (4.4,
    R7-14).
90. `fx-revaluation` - revaluation runs and a reporting currency computed at report time (R7-8,
    R7-Q11).
91. `intercompany-consolidation` - mirrored intercompany documents and consolidation runs (4.6,
    R7-15).
92. `bank-feeds` - provider-neutral feed adapter, EBICS first (R7-10, C7-2, C7-11).
93. `leases` - lease register, IFRS 16 engine when an IFRS reporter needs it (R7-13, R7-Q13).
94. `country-packs-fr-de-es-it` - curated packs for France, Germany, Spain and Italy in N3 order
    (N3, R1-7).
95. `e-invoicing-transmission` - one transmission adapter for Peppol access points and national
    platforms (R5-18).
96. `pwa-shell` - manifest, service worker and push, with the read cache of the offline set (7.9,
    R13-10 step 1, R13-Q5).
97. `offline-sync` - offline operation queue for time, expenses and receipts on the API; operations
    the server rejects go to a needs-attention list (R13-10 step 2, R13-Q5).
98. `backup-pitr` - WAL archiving behind a tool-neutral adapter with monthly drills, on
    automatically when a remote destination is configured in the agency and large-company presets,
    an option in the freelancer preset (8.3, R13-5, R13-Q2).
99. `high-availability` - two app containers for rolling restarts and a read-replica path; hosted
    availability published as monthly objectives (99.5 % freelancer, 99.9 % agency, 99.95 %
    dedicated large-company), not a contractual SLA with credits until hosted customers exist (8.3,
    R13-6, L15, R13-Q1).
100. `control-plane` - `apps/control-plane` provisioning instances on shared fleet services (5.4,
     R9-7, R9-8).
101. `hosted-billing` - hosted plans and meters billed from a Remit instance (5.5, R9-9).
102. `hosted-offboarding` - Data Act notice, transition, retrieval and the legal archive package
     (R12-8, R12-Q7).
103. `docs-site` - documentation site on Fumadocs (8.8, R13-12).
104. `storefront-connectors` - Shopify, WooCommerce and Amazon order connectors (R5-17).
105. `native-apps` - Expo (React Native) `apps/mobile` signing in to any instance by URL, after the
     PWA and the writable API, through the design gate (7.9, R13-10 step 3, R13-Q6).
106. `resource-booking` - rooms and equipment booking and automatic scheduling by dependencies (1.6,
     R3-16 step 14).

## Gaps

Every gap has exactly one owner: a change name from Next or `openspec/changes/`, `owner` (needs an
owner decision), or `accepted` (a known limit kept on purpose).

| Id      | Gap                                                                                                                                                                                                                                                                                        | Owner                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| GAP-1   | `tools/git-guard/classify.mjs` misses a push hidden behind a git alias (`git -c alias.p=push p`, or an alias set with `git config alias.*`), `Invoke-Expression`/`iex` bodies and `cmd /c` bodies. Agents may not edit their own guards, so the fix is the owner's                         | accepted                    |
| GAP-2   | The Claude deny `git config core.hooksPath*` also refuses reading the value, because prefix rules cannot tell a read from a write; the guard hook already distinguishes them                                                                                                               | accepted                    |
| GAP-3   | Claude path-scoped rule globs are not anchored to the repository root: `scripts/**` (comments) and `tests/**` (testing) also match a nested `scripts/` or `tests/` folder in any package. Harmless today; revisit if a pointer's scope matters                                             | accepted                    |
| GAP-4   | An app exposed without a proxy that overwrites `X-Forwarded-For` lets a caller choose the address keying every address-based limit and audit window                                                                                                                                        | accepted                    |
| GAP-6   | First-time enrolment keeps a race in Better Auth's `enable`: a tab that reads an unverified row while another tab's `verify-totp` marks it verified carries `verified: true` onto a new, unproven secret; it needs two requests of one user within milliseconds                            | owner                       |
| GAP-7   | The reconfigure hold cannot tell a missing session from a failed session read, so a transient read failure on `enable` for a verified user reaches Better Auth's handler, which replaces the factor                                                                                        | owner                       |
| GAP-12  | One settings singleton holds one global invoice series; a draft claims its number and an issued invoice can be soft-deleted                                                                                                                                                                | `issuance-series`           |
| GAP-13  | A payment belongs to one invoice and `chk_invoices_amount_paid` refuses overpayments                                                                                                                                                                                                       | `payments-allocation`       |
| GAP-14  | A late fee changes the total of an issued invoice instead of being its own document                                                                                                                                                                                                        | `invoice-corrections`       |
| GAP-15  | Contract signing uses one shared link, so any holder of the link can sign as any signer                                                                                                                                                                                                    | `contract-signing-sessions` |
| GAP-16  | `apps/web/features/clients/forget.ts` hard-deletes a client; retention settings are capped at 3650 days, shorter than ten years counted from year end                                                                                                                                      | `party-erasure-retention`   |
| GAP-17  | A restore rewinds series counters and brings back erased data, and issuance is not blocked afterwards                                                                                                                                                                                      | `restore-guard`             |
| GAP-18  | A webhook delivery is lost when the process stops between commit and the in-process handler                                                                                                                                                                                                | `command-layer-outbox`      |
| GAP-19  | One queue at worker concurrency 1: a 2,000-invoice render run blocks every other job for about 13 minutes; the app holds 30 idle database connections                                                                                                                                      | `job-queues`                |
| GAP-20  | Migrations run in the container entrypoint of the only app container: each recreate is a 3.5 s outage plus migration time, and no index is built concurrently                                                                                                                              | `migration-discipline`      |
| GAP-21  | axe finds six rule failures (including `button-name` and `color-contrast`) and no accessibility check runs in E2E                                                                                                                                                                          | `accessibility-gate`        |
| GAP-22  | The translation catalog is a TypeScript object (`apps/web/lib/i18n/locales/en.tsx`) that Weblate cannot edit                                                                                                                                                                               | `i18n-json-catalogs`        |
| GAP-23  | No correlation ids, traces or OTLP export; metrics are pull-only                                                                                                                                                                                                                           | `observability-tracing`     |
| GAP-24  | Recovery point is 24 hours or 7 days with no point-in-time recovery                                                                                                                                                                                                                        | `backup-pitr`               |
| GAP-25  | Activity feed read state is instance-wide, not per user                                                                                                                                                                                                                                    | `notifications-engine`      |
| GAP-26  | Lead notes are stored in plaintext while client notes are encrypted                                                                                                                                                                                                                        | `parties`                   |
| GAP-27  | Dashboard totals are per currency with no reporting currency                                                                                                                                                                                                                               | `fx-revaluation`            |
| GAP-28  | A project needs a client and a time entry needs a project                                                                                                                                                                                                                                  | `projects-time`             |
| GAP-29  | No web app manifest or service worker                                                                                                                                                                                                                                                      | `pwa-shell`                 |
| GAP-32  | InvoiceXpress API coverage (invoices, credit notes, receipts, transport documents, idempotent creation) and qualified seals on its PDFs are unverified                                                                                                                                     | `spike-fiscal-issuer`       |
| GAP-55  | First Peppol access point and first national platform (R5-Q10, R8 question 5)                                                                                                                                                                                                              | owner                       |
| GAP-56  | Second payroll provider (API) by first markets (R3-Q12)                                                                                                                                                                                                                                    | owner                       |
| GAP-57  | Whether the hosted offering brokers one bank-aggregator contract (R7-Q8)                                                                                                                                                                                                                   | owner                       |
| GAP-58  | Commercial check: InvoiceXpress or fiskaly terms and per-document price, passed into the hosted price corridor (D13, R1 C-7)                                                                                                                                                               | owner                       |
| GAP-59  | Commercial check: trust service providers that accept small self-hosted customers for hash signing, including one covering Portuguese state identity (R4-Q3)                                                                                                                               | owner                       |
| GAP-60  | Commercial check: Enable Banking terms for small self-hosted businesses (R7-Q8)                                                                                                                                                                                                            | owner                       |
| GAP-61  | OCR: cloud provider price and accuracy against a local model are unmeasured (R6-8, R6-Q11)                                                                                                                                                                                                 | `expenses`                  |
| GAP-62  | Which gateway payment pages publish accessibility conformance is unknown (R13-4)                                                                                                                                                                                                           | `hosted-checkout`           |
| GAP-63  | VIES API details are unconfirmed (R2-Q6)                                                                                                                                                                                                                                                   | `party-dedup-consent`       |
| GAP-64  | Which public-holiday dataset may be redistributed is unknown (R3-15)                                                                                                                                                                                                                       | `business-calendar`         |
| GAP-65  | Adviser: DL 28/2019 art. 4(1) reading, provider liability split, and whether Remit's PDF may coexist as a marked copy (D13, R14 question 5)                                                                                                                                                | owner                       |
| GAP-66  | Adviser: running an AGPL-3.0 engine as a separate service and inside a shared render pool (R4-Q8, C4-9)                                                                                                                                                                                    | owner                       |
| GAP-67  | Adviser: signature evidence kept to the contract class end, and whether a self-issued seal misleads (C4-8, R4-7)                                                                                                                                                                           | owner                       |
| GAP-68  | Adviser: D8 reworded to erase, pseudonymize, restrict and dispose; HMAC values of erased emails and tax IDs as personal data; retention rows per jurisdiction (C12-1, R12-Q6, R12-3)                                                                                                       | owner                       |
| GAP-69  | Adviser: EU Data Act arts. 25, 29 and 31 (30-day retrieval as minimum or maximum) and minimum durations in the hosted terms (R12-Q7, C12-8)                                                                                                                                                | owner                       |
| GAP-70  | Adviser: the EAA binds customers selling to consumers; whether portal payment of an existing invoice is covered (C13-2, R13-4)                                                                                                                                                             | owner                       |
| GAP-71  | Adviser: sensitive absence types, working-time packs, pay transparency and AI Act duties in recruitment, candidate retention, labour cost posting (R3-Q3, R3-Q14, C3-10, R2-9, R3-4)                                                                                                       | owner                       |
| GAP-72  | Adviser: revenue recognition granularity, deposit VAT point, late-payment compensation and interest as pack data (R5-Q12, R5-5, R5-3)                                                                                                                                                      | owner                       |
| GAP-73  | Adviser: LIFO for a US tax book, sequential registration of received invoices, backdated valuation corrections, drop-shipping VAT chain, mileage rate data (C6-1, R6-2, R6-10, R6-16, R6-7)                                                                                                | owner                       |
| GAP-74  | Adviser: redistribution of DATEV SKR charts (R7-Q7)                                                                                                                                                                                                                                        | owner                       |
| GAP-75  | Adviser: jurisdictions mandating stricter separation of duties (R9-3)                                                                                                                                                                                                                      | owner                       |
| GAP-76  | Adviser: consent basis for B2B email per jurisdiction and how long unconfirmed intake may be kept (R2-5, R2-7)                                                                                                                                                                             | owner                       |
| GAP-77  | Adviser: whether a listed AI use falls under AI Act Annex III (R11-13)                                                                                                                                                                                                                     | owner                       |
| GAP-78  | Adviser: e-invoicing mandate dates per country and the Portuguese qualified-seal date (OE2027) re-checked each budget year (R1-7, R14-6)                                                                                                                                                   | owner                       |
| GAP-79  | Adviser: the licence (AGPL-3.0 for app, worker and control-plane, MIT for `packages/sdk`) is reviewed before external pull requests are accepted; CLA versus DCO stays open until then (R1-7)                                                                                              | owner                       |
| GAP-80  | Adviser: OSS registration and B2C VAT for hosted pricing by seats and resources without a merchant of record (R9-6)                                                                                                                                                                        | owner                       |
| GAP-81  | Adviser: attribution for packs seeded from gobl regime data under Apache-2.0 (R8-6)                                                                                                                                                                                                        | owner                       |
| GAP-82  | Adviser: retention duties for issued documents through the hosted suspension stages up to termination (R9-7)                                                                                                                                                                               | owner                       |
| GAP-83  | Adviser: contacts cannot turn off payment reminders as contractual communication (R10-10, R5-13)                                                                                                                                                                                           | owner                       |
| GAP-84  | The export of each product in the R1-5 importer waves is unverified (R1-4)                                                                                                                                                                                                                 | `import-export`             |
| GAP-85  | No rule lists what a new workspace package joins (Dockerfile manifest copies, root `typecheck`, coverage include, changelog `SHIPPED_ROOTS`, ESLint and `.claude/rules` globs, Vitest `maxWorkers`) or the worker's `apps/web` boundary; `.agents/rules/architecture.md` should state both | owner                       |
| GAP-86  | `apps/worker` depends on `@remit/web` through its `exports` map, one application on another rather than a shared package, until `job-queues`, `command-layer-outbox` or a `packages/db` change moves what the worker needs out of `apps/web`                                               | `job-queues`                |
| GAP-87  | `apps/web/tsup.scripts.config.ts` builds the `remit:*` and `migrate` bundles the image runs, but the changelog gate's `SHIPPED_FILES` does not name it, so a change to it needs no release note                                                                                            | owner                       |
| GAP-89  | Only `remit:seed-demo` sets `proposals.view_count` and nothing sets `first_viewed_at` or `last_viewed_at` (invoices: `apps/web/features/invoices/publicView.ts`), so a proposal sent in the app shows 0 views and the dashboard flags it unopened after 5 days                             | `proposal-revisions`        |
| GAP-90  | The data class registry (`apps/web/database/dataClasses/`) does not cover custom fields                                                                                                                                                                                                    | `custom-fields`             |
| GAP-91  | Per-row resolution of the data class registry's `fromParent`, `fromReferencingColumn`, `states`, polymorphic and by-value subjects belongs to its consumers, none of which exist yet                                                                                                       | accepted                    |
| GAP-92  | The data class registry makes the Portuguese customer-facing quote a fiscal document only once `legal-entities` gives it an entity regime                                                                                                                                                  | `legal-entities`            |
| GAP-93  | Data class subject roots are today's tables (`clients`, `client_contacts`, `leads`, `users`) until `parties` re-points the paths                                                                                                                                                           | `parties`                   |
| GAP-94  | The data class registry declares the `verifications` subject `indirect`: Better Auth encodes the identifier per flow                                                                                                                                                                       | accepted                    |
| GAP-95  | A name column never identifies a data subject by value on its own (`email_logs.recipient_name`, `contract_signatures.signer_name`); a consumer matches on the email column                                                                                                                 | accepted                    |
| GAP-96  | Nothing tests that the data class registry's upload references without a foreign key agree with `readUploadReferences` in `apps/web/lib/storage/objectDeletions.ts`                                                                                                                        | accepted                    |
| GAP-97  | `audit_logs.target_entity_type` is text, so the data class test cannot prove the polymorphic target list complete; a writer that passes a new value is caught only by review                                                                                                               | accepted                    |
| GAP-98  | Sensitivity does not imply encryption: the data class test requires every encrypted column to be `sensitive` or `secret`, not the reverse; `settings.paymentBankName` and `settings.paymentInstructions` are `sensitive` and stored in plaintext                                           | accepted                    |
| GAP-102 | Two Better Auth instances that share a secret accept each other's cookie-cached sessions: each auth instance needs its own secret (`spike-better-auth` proof 1)                                                                                                                            | `portal-accounts`           |
| GAP-103 | Any signed-in user may register up to `providersLimit` (default 10) SSO providers that only it may manage; R9-8 needs administrator-only SSO management: the exact `/sso/` management paths in `disabledPaths`; never `pkce: false` (`spike-better-auth` proof 2)                          | `enterprise-sso`            |
| GAP-104 | SCIM deactivation only deletes sessions: refuse re-sign-in in `session.create.before` on a disabled state kept by `identity.reconcileUser`; cookie-cached sessions live until the cache expires: accept or use `disableCookieCache` (`spike-better-auth` proof 4)                          | `enterprise-sso`            |
| GAP-105 | `twoFactor` gates only `/sign-in/email`, `/sign-in/username` and `/sign-in/phone-number`: a portal contact's factor gates neither email OTP nor magic link, and the stamp has no value for a portal sign-in with a second factor (`spike-better-auth` proof 6)                             | `portal-accounts`           |
| GAP-106 | A gap id is never reused once used (GAP-99 to GAP-101 were briefly reused by `spike-better-auth`), but no rule says so: `openspec/README.md` should state it                                                                                                                               | owner                       |
| GAP-107 | Better Auth's SCIM plugin needs native adapter transactions (501 on `/scim/v2/` without them): production's Drizzle adapter must set `transaction: true`, which turns every Better Auth `runWithTransaction` into a real transaction                                                       | `enterprise-sso`            |
| GAP-108 | Better Auth writes deterministic base64url ids to `verification` (SAML assertion-ID replay) and `oauthClientAssertion` (`private_key_jwt` replay): both id columns must stay `text`, since a `uuid` column fails the write                                                                 | `enterprise-sso`            |
| GAP-109 | The OAuth and MCP discovery documents (`/.well-known/oauth-authorization-server/…`, `/.well-known/oauth-protected-resource/…`) are served at the origin root, outside Better Auth's base path: Next.js routes there must forward to the workforce handler                                  | `public-api-v2`             |
| GAP-110 | Sessions created before the `auth_method` stamp carry none, so a re-issue on one is refused or stamped with a method it did not use: the stamp needs a backfill, a deliberate default or signing those sessions out                                                                        | `mfa-policy`                |
| GAP-111 | With adapter transactions off, a refused session re-issue does not roll back: `/change-password` with `revokeOtherSessions` answers 500 with the new password saved and every session deleted; `/two-factor/disable` with the factor removed                                               | `mfa-policy`                |
| GAP-112 | `disabledPaths` applies only to HTTP requests: server-side `auth.api` calls still reach disabled routes, and `requestPasswordResetEmailOTP` then `resetPasswordEmailOTP` give a portal contact a credential (password) account                                                             | `portal-accounts`           |
| GAP-114 | The worker logs failed jobs but no job completion (`apps/web/lib/jobs/worker.ts`), so an operator or a check can confirm a job ran only by reading the queue                                                                                                                               | `job-queues`                |
| GAP-115 | Open-source BullMQ 6.7.6 (Redis or its Postgres backend) cannot cap or interleave a group's jobs in one queue: one entity's backlog took every worker slot and the next entity waited behind all of it; fairness needs BullMQ Pro or a hand-built allocator (`spike-job-queue` proof 3)    | `job-queues`                |
| GAP-116 | pg-boss 12.40.1 keeps a finished job for an age only (`deleteAfterSeconds`) and has no count cap like production's `removeOnComplete` (at most 1,000): a queue capped at 2 kept all 4 completed jobs, so its table holds every job completed in the window (`spike-job-queue` proof 4)     | `job-queues`                |
| GAP-117 | Drain throughput is no acceptance criterion: pg-boss workers wait their polling interval, so a 2,000-job transaction took 101 s to start and a capped run drained 5.4 jobs/s; measure `batchSize` + `burstWhenBatchFull` at 378 ms handlers until cap and handler time bound it            | `job-queues`                |
| GAP-118 | pg-boss needs production timing settings: crash redelivery took about 13 s with `heartbeatSeconds` 10 and 2 s monitor and supervise intervals, 62 s at the 60 s monitor default, and `expireInSeconds` (15 min by default) without a heartbeat                                             | `job-queues`                |
| GAP-119 | The exhausted handler must be driven by the dead letter queue: a pg-boss handler learns its final attempt only from `retryCount` and `retryLimit`, so an attempt lost to a dead worker or to expiry never runs it                                                                          | `job-queues`                |
| GAP-120 | Failed jobs must stay 7 days: pg-boss applies one `deleteAfterSeconds` to every finished job, so a failed job outlives 24 h only as its dead letter copy                                                                                                                                   | `job-queues`                |
| GAP-121 | `/api/metrics` per-state counts on pg-boss come from the monitor's cache (`getQueueStats`), up to a minute behind by default; the counts need a read that bypasses it                                                                                                                      | `job-queues`                |
| GAP-122 | pg-boss job ids must be UUIDs: production's readable deterministic ids (`apps/web/lib/jobs/jobId.ts`) become name-based UUIDs                                                                                                                                                              | `job-queues`                |
| GAP-123 | pg-boss deletes a waiting or delayed job after `retentionSeconds` (14 days by default), which must be set above the longest delay Remit schedules                                                                                                                                          | `job-queues`                |
| GAP-124 | The rate-limit trip counter (`apps/web/lib/rateLimit/tripCounter.ts`) has no Postgres form: it needs the limiter's single-statement upsert with the carried count and its expiry                                                                                                           | `job-queues`                |
| GAP-125 | Redis is still in `docker-compose.yml`, the environment schema (`REDIS_URL`, boot-fatal), the installer and the docs, though the default instance no longer needs it                                                                                                                       | `job-queues`                |
| GAP-127 | `.agents/rules/testing.md` does not state the upgrade-guard suite conventions `apps/web/tests/better-auth/` and `apps/web/tests/job-queue/` rely on: a `test.fails` named after its gap, and slow proofs in `*.slow.ts` run only from an explicit command (`test:job-queue`)               | owner                       |
| GAP-128 | `audit.seal.sweep` needs completion and failure retention on pg-boss matching its BullMQ template's `removeOnComplete: true` and `removeOnFail: true`: pg-boss keeps a finished job for an age only (GAP-116), and the sweep finishes 17,280 jobs a day (`audit-principal-shape` A42)      | `job-queues`                |
| GAP-130 | Panel-managed hosts (Coolify, Dokploy) run neither `install.sh` nor `upgrade.sh`, so nothing creates the audit signing key or `REMIT_AUDIT_DIR`, or gives them and the data directory to uid 1001: the operator does it by hand (`docs/deploy/coolify-and-dokploy.md`, step 3)             | owner                       |
| GAP-132 | `/api/metrics` Redis counters `remit:metrics:scheduled_jobs`, `remit:metrics:audit_write_failures` and `remit:metrics:audit_sealer` (`apps/web/lib/jobs/stats.ts`, `apps/web/lib/audit/writeFailures.ts`, `sealerStatus.ts`) need a Postgres form, or are lost when Redis leaves (GAP-125) | `job-queues`                |
| GAP-133 | In development `pnpm dev` loads the root `.env` into the web process, which may then receive the audit signing key file's path, never the key: only the Compose topology guarantees the web server never holds the key (`audit-principal-shape` section 12)                                | accepted                    |
| GAP-134 | An audit entry written best-effort, by a write with no transaction to join, is lost when its insert fails; only the log line and `remit_audit_write_failures_total` show it (`apps/web/lib/audit/writeAuditEntry.ts`, `audit-principal-shape` Q2)                                          | `command-layer-outbox`      |
| GAP-135 | The audit chain proves sealed entries unchanged, not their writers honest: whoever holds the signing key and can write the database around its guards can rewrite every entry after the last checkpoint that left the host; only an anchor kept off the host shows it (section 10)         | accepted                    |
| GAP-136 | A checkpoint writer whose connection drops between its commit and its synced anchor line loses the anchor lock with the session, so the next checkpoint's line can land first (`apps/web/features/auditChain/checkpointWrites.ts`)                                                         | `audit-chain-hardening`     |
| GAP-137 | `remit:audit verify` trusts a `key_reset` line on its own signature and a `fork` line under any trusted key: someone who can write the database around its guards and append to the anchor log can rewrite history under a key of their own and exit `0` with warnings (A38)               | accepted                    |
| GAP-138 | A `fork` anchor line explains checkpoints only in its own source: an `--anchor` archive taken after the restored one and before the restore is reported as a rollback (`apps/web/features/auditChain/services/verifyAnchors.ts`)                                                           | `audit-chain-hardening`     |
| GAP-139 | `remit:audit verify` warns of a stalled sealer after a fixed five minutes (`STALLED_AFTER_MICROS` in `apps/web/features/auditChain/services/verify.ts`), not after a threshold the operator sets                                                                                           | `audit-chain-hardening`     |
| GAP-140 | A restore stopped by an unverified audit chain leaves the restored database in place, unsealed, with no new epoch and rows carrying the other cluster's transaction ids, so the sealer may stall until the instance is restored again                                                      | `audit-chain-hardening`     |
| GAP-141 | A restore of an archive older than an audit key rotation stores only the current key, so the superseded timeline's checkpoint lines signed by a key in between report `anchor_key_missing`                                                                                                 | `audit-chain-hardening`     |
| GAP-142 | Audit key rotation retires no key: a leaked old signing key still signs checkpoints `remit:audit verify` trusts (`apps/web/features/auditChain/services/verifyAnchors.ts`)                                                                                                                 | `audit-chain-hardening`     |
| GAP-143 | `remit:audit rotate-key` commits the key change entry and the new public key before appending the anchor line, so a failed append leaves a recorded change whose key was discarded, and a re-run records another (`apps/web/scripts/core/auditChain/runRotateKey.ts`)                      | `audit-chain-hardening`     |
| GAP-144 | `remit:audit rotate-key` needs write access to the key file's directory: on a read-only mount it fails or names a staged seed to move by hand, and under Compose an anchor log it creates is root's until `_create-audit-signing-key.sh` gives it back (`docs/operations/UPGRADE.md`)      | `audit-chain-hardening`     |
| GAP-146 | `_create-audit-signing-key.sh` reports success but misses a key under Windows' Temp folder: Git Bash names it `/tmp/...`, which Docker Desktop resolves inside its own VM, so after `remit:audit rotate-key` the key stays root's and the worker restarts in a loop                        | `audit-chain-hardening`     |
| GAP-147 | A holder of `REMIT_ENCRYPTION_KEY`, as `app` is, can alter a backup's invoices or files: its checkpoint covers only the audit log. Signing the manifest is not enough: restore accepts unsigned archives and only warns of an unknown key, so it must refuse both unless overridden        | `audit-chain-hardening`     |
| GAP-150 | Invoice, late-fee, recurring-invoice and card-payment audit entries hold an amount and no currency, so a sealed 500 may be 5.00 EUR or 500 JPY and cannot be corrected later (`apps/web/lib/audit/events.ts`)                                                                              | `audit-amount-currency`     |
| GAP-151 | The export of one client gives its default hourly rate with an empty currency when the client follows the instance default, which only the whole-instance export names (`apps/web/features/dataExport/services/exportSubgraphTables.ts`)                                                   | `require-client-currency`   |
| GAP-152 | An expense edited or deleted while it is being billed is stamped with other figures than its invoice line: neither side locks it (`apps/web/features/expenses/mutations.ts`, `apps/web/features/invoices/billing.ts`)                                                                      | `billed-work-integrity`     |
| GAP-153 | Editing a draft invoice rewrites its lines without the link to billed work, so removed time or expenses stay marked as invoiced on no invoice (`apps/web/features/invoices/mutations.ts`, `apps/web/features/invoices/invoiceWrites.ts`)                                                   | `billed-work-integrity`     |
| GAP-154 | Billing appends to a draft whose status it reads without a lock, so a line can land on an invoice sent at that moment (`resolveTarget` in `apps/web/features/invoices/billing.ts`)                                                                                                         | `billed-work-integrity`     |
| GAP-155 | The recurring form accepts 1.5 included hours and the integer column refuses them, so the save fails with a generic error (`apps/web/features/recurringInvoices/schemas.ts`, `apps/web/database/schema/recurringInvoices.ts`)                                                              | `small-money-fixes`         |
| GAP-156 | Eight amount fields show the hint `0.00` in every currency, and JPY refuses an amount written that way (`apps/web/lib/i18n/locales/en.tsx`)                                                                                                                                                | `small-money-fixes`         |
| GAP-157 | The page of a client billed only in other currencies says "No activity in 6 months" beside a chart of its invoices (`apps/web/features/clients/components/ClientWorkspace/charts.tsx`)                                                                                                     | `small-money-fixes`         |
| GAP-158 | `calculateRetainerUsage` returns `overageCents` and `remainingHours`, which only its tests read (`apps/web/features/recurringInvoices/services/retainerPool.ts`)                                                                                                                           | `small-money-fixes`         |
| GAP-159 | A discount of zero reads `-€0.00` in the totals of a form, on the detail pages and on the public invoice, because zero is negated before it is formatted (`apps/web/features/invoices/components/InvoiceForm/InvoiceTotalsPanel.tsx`, `PublicInvoicePage/PublicInvoiceSummary.tsx`)        | `small-money-fixes`         |
| GAP-160 | Choosing a fixed or percentage discount and leaving its value empty disables Save with no message, because empty amounts are not checked again (`revalidateAmounts` in `apps/web/lib/utils/amounts.ts`)                                                                                    | `small-money-fixes`         |
| GAP-161 | New invoices, proposals and expenses start in the instance default currency, also on a project in another one (`InvoiceForm.tsx`, `ProposalForm.tsx` and `ExpenseForm.tsx` in their `apps/web/features/` folders)                                                                          | `small-money-fixes`         |
| GAP-162 | The merge variable `client.currency` prints nothing for a client that follows the instance default (`apps/web/features/templates/services/mergeFields.ts`, `documentData.ts` in invoices, proposals and contracts)                                                                         | `require-client-currency`   |
| GAP-163 | Three unique-violation messages never show: the check reads `error.code`, but Drizzle puts the code on `error.cause` (`apps/web/features/clients/mutationContext.ts`, `apps/web/features/contracts/mutations.ts`, `apps/web/features/invoices/conversion.ts`)                              | `small-list-fixes`          |
| GAP-164 | Opening page 3 of a list with an amount filter jumps to page 1 after 400 ms, because the filter sets itself again when it mounts (`apps/web/components/ui/DataTable/DataTableRangeFilter.tsx`)                                                                                             | `small-list-fixes`          |
| GAP-165 | The sort headers of a project's own invoice and proposal tables do nothing: the table leaves sorting to the server, whose query ignores it (`apps/web/features/invoices/queries.ts`, `apps/web/features/proposals/queries.ts`, `apps/web/hooks/useDataTable.ts`)                           | `small-list-fixes`          |
| GAP-166 | Editing any field of a time entry works out its rate again, so correcting a note can price old work at today's rate (`updateTimeEntry` in `apps/web/features/timeTracking/mutations.ts`)                                                                                                   | `billed-work-integrity`     |
| GAP-167 | The row menu of a running time entry has no Delete, so an owner has to select the row and use the bulk action (`apps/web/features/timeTracking/components/TimeTrackingPage/columns.tsx`)                                                                                                   | `small-list-fixes`          |
| GAP-168 | Six row mappers fall back to the default currency on columns that are never null, which has no effect and teaches the opposite of the query rule (`queries.ts` and `overviewQueries.ts` in `apps/web/features/invoices/` and `apps/web/features/proposals/`)                               | `small-list-fixes`          |
| GAP-169 | The Unreleased upgrade notes list migrations up to `0025` and owner decision 2 allows none for later ones, so the section goes: no release exists to upgrade from (`CHANGELOG.md`, `apps/web/drizzle/migrations/`)                                                                         | `drop-old-data-support`     |
| GAP-170 | Changing a client's currency sends `project.updated` to webhooks also for moved projects in the trash, which subscribers already saw deleted (`apps/web/features/clients/mutations.ts`)                                                                                                    | `webhooks-v2`               |
| GAP-171 | Comments, tests and one error message say "integer cents" for amounts in ISO minor units (`lateFee.ts`, `invoiceStatusView.ts`, `calculateOutstandingBalance.ts` and `summarizeTopClients.ts` under `apps/web/features/*/services/`)                                                       | `rename-minor-units`        |
| GAP-172 | With `NODE_ENV=development`, `remit:seed-demo` prints the i18next configuration before its own output, because it loads the translations (`apps/web/lib/i18n/i18n.ts`, `apps/web/scripts/core/seedDemo/plan.ts`)                                                                           | `i18n-json-catalogs`        |
| GAP-173 | Erasing a client can deadlock with a reorder of its tasks or a delete of its payment, which fails with a generic error; five refusals end the erasure (`apps/web/features/clients/forget.ts`, `apps/web/features/tasks/mutations.ts`, `apps/web/features/payments/paymentWrites.ts`)       | `party-erasure-retention`   |
| GAP-174 | The retention purge of a trashed task can deadlock with billing the time of that task; the purge loses and the queue tries again (`apps/web/features/trash/purge.ts`, `apps/web/features/invoices/billing.ts`)                                                                             | accepted                    |
| GAP-175 | The integration suite fails now and then with `deadlock detected`: the TRUNCATE before each test meets a background job of the test before it (`apps/web/tests/integration/setup.ts`, the `scheduledBackup` and `queueRoundTrip` suites). The file passes alone                            | `job-queues`                |
| GAP-176 | The client endpoints of API v1 answer 500 when one client's open invoices add up beyond the safe integer range, which takes about 90 trillion in a currency with two decimals (`apps/web/features/api/responseSchemas.ts`, `apps/web/features/clients/queries.ts`)                         | accepted                    |
| GAP-177 | The document builders read the whole client row, so a default rate damaged outside the app fails every document and email of that client (`documentData.ts` in invoices, proposals and contracts, `apps/web/features/creditNotes/pdfDocument.ts`)                                          | accepted                    |
| GAP-178 | Card payment is offered in a two-decimal currency Stripe does not support, or below its minimum charge; the session then fails to open and nothing is charged (`apps/web/features/payments/services/stripeAmount.ts`)                                                                      | `payments-allocation`       |
| GAP-179 | Rates are checked against a year of hours, so a longer timer or retainer overage can still be too large: the stop is refused, or the schedule's job fails (`apps/web/features/timeTracking/mutations.ts`, `apps/web/features/recurringInvoices/services/refuseUnsafeInvoice.ts`)           | accepted                    |
| GAP-180 | `.agents/rules/routes.md` sends every breaking change of the API to `/api/v2`, while owner decision 2 changes v1 in place until the first release; the rule should say from when it applies                                                                                                | `complete-agent-rules`      |
| GAP-181 | `.agents/rules/testing.md` names neither `toStoredAmount` (`apps/web/tests/support/storedAmount.ts`), which keeps a test free of stored integers, nor the helpers that interleave two transactions (`apps/web/tests/integration/heldTransactions.ts`)                                      | `complete-agent-rules`      |
| GAP-182 | `.agents/rules/queries.md` does not say that a read of `settings` or `clients` names its columns, although one amount that cannot be read fails a read of the whole row (`apps/web/database/storedAmount.ts`)                                                                              | `complete-agent-rules`      |
| GAP-183 | On a partly paid or credited invoice the mark-paid dialog shows the total while `markInvoicePaid` records the outstanding balance (`apps/web/features/invoices/components/InvoiceDetailPage/InvoiceDetailPage.tsx`)                                                                        | `small-money-fixes`         |
| GAP-184 | The contracts status filter matches the stored status while the list shows the derived one, so filtering by `expired` or `sent` returns the wrong rows (`apps/web/features/contracts/queries.ts`)                                                                                          | `derive-contract-expiry`    |
| GAP-185 | With no settings row the SMTP form offers port 587 with secure on, a pairing that usually fails the TLS handshake; verify it against the transport first (`apps/web/features/settings/email/queries.ts`)                                                                                   | `small-list-fixes`          |
| GAP-186 | `mergeFields.ts` says a missing merge value shows its raw token, while it prints blank, which is the behaviour to keep: the comment is wrong (`apps/web/features/templates/services/mergeFields.ts`)                                                                                       | `drop-old-data-support`     |
| GAP-187 | Verify both first: a lead reads as converted from `convertedAt` but converts again by `convertedToClientId`, and `updateTaskStatus` takes a column position outside a transaction (`apps/web/features/leads/`, `apps/web/features/tasks/`)                                                 | `small-list-fixes`          |
| GAP-188 | A failed first registration leaves the `instance` claim with no owner, so the next visit shows the login page and no one can sign in; the operator reinstalls per `docs/operations/INSTALL.md` (`apps/web/lib/auth/registrationGate.ts`)                                                   | accepted                    |
