# Architecture Rules

## Pre-work modularity check

Before adding a feature, service, mutation, query, hook, component, schema or utility, stop at the
first rung that solves the task:

1. Does it need to exist at all? If the task does not require it, do not write it.
2. Does this codebase already have it (`packages/core/`, `apps/web/lib/utils/`, `apps/web/lib/`,
   `apps/web/hooks/`, `apps/web/components/ui/`, the relevant feature barrel)? Reuse it.
3. Does the standard library or a native platform feature (Next.js, React, the web platform,
   PostgreSQL, Drizzle, Zod) do it? Use it.
4. Can an installed dependency do it? Reuse it before adding one.
5. Can it be one line? Keep it one line.
6. Only then write the minimum that works.

Never trade away trust-boundary validation, error handling, data-loss safety, security or
accessibility for brevity. If you write it, place it in the narrowest correct layer after reading
the nearest comparable file in the same feature and layer.

## Feature module shape

Each feature lives under `apps/web/features/<feature>/` and is a closed module. One responsibility
per file; add only the files the feature needs now.

- `features/<feature>/components/` - React UI and module-private contracts only (see
  `components.md`).
- `features/<feature>/hooks/` - feature-scoped hooks (see `hooks.md`).
- `services/` - pure business logic; no framework or IO imports.
- `engine/` - the canvas editor's pointer runtime (gesture machinery, its hooks, module stores and
  overlay components), which is one cohesive unit that belongs to none of the other folders. Only
  `apps/web/features/templates/` has one; do not copy it without an equally strong reason.
- `labels.ts` - domain value → translation key, icon name, badge variant.
- `queries.ts` - reads via Drizzle; server-only.
- `mutations.ts` - writes (server actions); server-only. Splits into `<concern>Mutations.ts` at the
  line ceiling (`actions.md`, "Splitting `mutations.ts`").
- `schemas.ts` - Zod schemas and their inferred types.
- `types.ts` - public types not derivable from schemas.
- `events.ts` - event subscriptions and emissions; a subscriber to many features splits into
  `events/` by emitting feature (`events.md`).
- `index.ts` - client-safe barrel: components, schemas, types, client-safe code only.
- `server.ts` - optional server-only barrel: queries and entrypoints that may import `@/database`,
  `next/headers`, auth server APIs or other IO.

## Boundary rule

`features/A` imports from `features/B` only through a public door:

- `features/B/index.ts` for client-safe code;
- `features/B/server.ts` for server-only code;
- `features/B/systemWrites.ts` for the session-free writes a background job calls;
- `features/B/services` for a pure domain rule. A pure module reaches no component, `"use server"`
  module or other feature's server graph, so it can never close an import cycle and is safe in the
  browser, the server, the worker and a unit test. Use it when the rule is all you need — the root
  barrel re-exports components and `server.ts` reaches mutations, and either can close a cycle.
  `apps/web/features/clients/publicQueries.ts` reads the contract display status this way, because
  `apps/web/features/contracts` reaches `apps/web/features/clients/server` through its own
  mutations.

Never export database/auth/server-only code from `index.ts`. Sibling files inside a feature import
by direct path. Never restate another feature's rule to avoid a cycle; import it through the
services door. Types from `apps/web/database/schema` are shared substrate and may be imported
directly. Enforced by `no-restricted-imports` (`featureBoundaryRule` in `eslint.config.mjs`).

## Purity rule for `services/`

Every non-trivial calculation, state transition, validation or transformation lives in
`features/<feature>/services/` as a pure function. Services never import `next/*`, `react`,
`drizzle-orm/*`, `@/database`, `@/lib/auth`, `@/lib/logger`, storage, email or payment clients, or
any IO module (`pureServicesRule` in `eslint.config.mjs` enforces the framework and database part).
They receive all data as arguments and return all data; they do not read the session, headers,
environment, database, request state or global mutable state. Why: millisecond Vitest runs without
mocks, refactor confidence when the ORM or framework changes, and a move into `packages/core`
without a rewrite. That package exists; a feature's services move into it with the change that
rewrites them, never as a bulk move.

## `packages/core`

`@remit/core` holds the pure helpers every layer shares: money parsing and arithmetic (`money.ts`),
exact decimals (`decimal.ts`), the ISO 4217 currency table (`currencies.ts`), date-time conversion
(`datetime.ts`), locale-aware formatting (`format.ts`), formatting locales (`locale.ts`), CSV
serialization (`csv.ts`), HTML escaping (`html.ts`), URL checks (`url.ts`) and string helpers
(`string.ts`). Callers import it only through its `index.ts` door
(`import { formatCurrency } from "@remit/core"`); files inside the package import each other by
relative path, and their tests sit in `packages/core/__tests__/`. `apps/web/lib/utils/` keeps the
helpers that need the browser, the request, the translations or a web-only library (`amounts`, `cn`,
`dataTable`, `exportTableToCsv`, `downloadCsv`, `request`, `response`, `searchParams`) and does not
re-export core.

The package runs in the browser, the Next.js server, the worker bundle and a unit test, so it is
pure throughout: no `next`, `react`, `drizzle-orm` or `postgres` import, no Node IO module (`fs`,
`net`, `child_process` and the rest, with or without `node:`), no `@/` path, no `@remit/web` or
`@remit/worker` and no relative path into `apps/`, and no `process` or `document` global. Everything
arrives as an argument. Enforced by `pureCoreImportRule`, `pureCoreGlobalsRule` and, for the
`import()` and `globalThis.` spellings, `pureCoreSyntaxSelectors` in `eslint.config.mjs`, applied to
every non-test file under `packages/core/`.

## Work placement

| Work kind                                     | File                                |
| --------------------------------------------- | ----------------------------------- |
| Read a record or list                         | `queries.ts`                        |
| Write, create, update, delete                 | `mutations.ts` (server action)      |
| Business logic, calculation, state transition | `services/<name>.ts`                |
| Input shape and validation                    | `schemas.ts`                        |
| Public types consumed by other features       | `types.ts` or `index.ts`            |
| Cross-feature event wiring                    | `events.ts`                         |
| Pure string/date/number/money helper          | `packages/core/<name>.ts`           |
| Request, response or browser helper           | `apps/web/lib/utils/<name>.ts`      |
| Shared UI primitive                           | `apps/web/components/ui/<Name>.tsx` |

## Thin orchestrators

Server actions and read functions validate input with Zod, call `services/` for business logic, and
use Drizzle for persistence. They contain no branching business logic: a status-transition check is
`canTransitionInvoiceStatus(current, "paid")` in a service, never a chain of `if (status === ...)`
returns in the action.

## Shared helper placement and abstraction threshold

Cross-feature helpers that are pure (string, date, number and object normalization, URL-safe
formatting) belong in `packages/core/`; those that need the request, the response, the browser or a
web-only library (request metadata) belong in `apps/web/lib/utils/`. Feature-specific write plans
and persistence details stay in their feature.

Extract shared logic only when the behaviour is identical, the call sites need the same inputs, the
return shape is stable and the error behaviour is the same. Do not extract when return columns,
no-op behaviour, translation keys or field semantics, or rollback/cleanup semantics differ, when
generic Drizzle typing makes call sites harder to read, or when the only shared part is incidental
setup. Standing cases: settings write guards (session, owner role, audit setup) and settings upsert
helpers stay local until a deliberate design exists; `getChangedFields` is shared only once value
unions and behaviour align; `emptyToNull` only once trimming and `string | null` input are decided;
upload cleanup only once log names, rollback and old/new cleanup semantics match; Zod fragments only
when messages and field semantics match; password rule refinements only through a schema factory
that preserves flow-specific translation keys and field names.

## Zod at every boundary

Every server action, public endpoint and settings read validates input with Zod `safeParse`
(`remit/validate-before-io` enforces it before IO in mutations, queries, public modules and routes).
Environment variables are validated at boot in `apps/web/lib/config/env.ts` and the process exits on
failure. No data crosses a trust boundary unvalidated; see `types.md` for the bans on `any` and
non-null assertions.

## Background work and caching

Scheduled and asynchronous server work runs only through the BullMQ job layer in
`apps/web/lib/jobs/` (`enqueue.ts`, `schedules.ts`), never an in-process timer. Remit has no
application cache, and adding one needs an owner decision.

## Adding an environment variable

Variables are defined once in the Zod schema in `apps/web/lib/config/envSchema.ts` and read through
the `env` object from `apps/web/lib/config/env.ts`; application code never reads `process.env`
directly.

1. Add the variable to `apps/web/lib/config/envSchema.ts`. Optional variables use
   `optionalEnvString` so blank values become `undefined`. Never use the `NEXT_PUBLIC_` prefix:
   Next.js freezes it into the bundle at build time, and a published image must run at any address.
   A value the browser needs is read on the server and passed down.
2. Document it in `.env.example` with a safe placeholder, never a real secret.

Required secrets also follow `security.md`: validated here, never logged, never returned in a
response.
