import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, test } from "vitest"

const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url))

const SCANNED_ROOTS = ["apps/web", "apps/worker"]

// `lib/audit` builds and inserts every row; the migrations are SQL, not source.
const SKIPPED_PATHS = new Set(["apps/web/lib/audit", "apps/web/drizzle"])

const SKIPPED_DIRECTORIES = new Set(["node_modules", ".next", "dist", "coverage", ".tmp"])

// The test files allowed to insert into `audit_logs` outside `lib/audit`, and why. A hardcoded list
// because it is the guard: anything added here is a second writer a reviewer has to accept.
const ALLOWED_FILES = new Set([
  // Inserts rows shaped as they were before `0013_boring_sabretooth.sql` into a scratch schema it
  // always rolls back, to replay that migration over them.
  "apps/web/database/__tests__/auditLogsExpand.integration.test.ts",
  // Inserts 100,000 rows in one statement through the table's triggers, which the writer's one row
  // per call cannot do in a test's time; rows in transactions it holds open on connections of their
  // own, which the writer's Drizzle executor cannot back; and rows the writer cannot produce:
  // metadata the encoding refuses, and values computed while the row is built.
  "apps/web/features/auditChain/__tests__/sealer.integration.test.ts",
  // Inserts the 5,000 rows a checkpoint waits for in one statement, which the writer's one row per
  // call cannot do in a test's time.
  "apps/web/features/auditChain/__tests__/checkpoint.integration.test.ts",
  // Tampers as a superuser: rows carrying another transaction's id, a backdated time or a chosen
  // `seq`, around the trigger that stamps them, and metadata the encoding refuses, none of which
  // the writer can produce.
  "apps/web/features/auditChain/__tests__/verify.integration.test.ts",
  // Inserts rows whose metadata is computed while the row is built, to probe whether the
  // transaction already holds its id then, including under the replica role, none of which the
  // writer can produce.
  "apps/web/features/auditChain/__tests__/watermarkPreconditions.integration.test.ts",
  // Inserts metadata the encoding refuses (`1.0` as a jsonb number), which the writer cannot
  // produce from a JavaScript value, to show an adoption rolls back on it.
  "apps/web/scripts/core/auditChain/__tests__/adopt.integration.test.ts"
])

const SOURCE_FILE = /\.(?:[cm]?[jt]s|tsx|jsx)$/

const INSERT_PATTERNS = [
  // Drizzle, however the table is reached: `insert(auditLogs)`, `tx.insert(schema.auditLogs)`.
  /\binsert\(\s*[\w$.]*\bauditLogs\s*\)/,
  // Raw SQL, quoted or schema-qualified or not.
  /\binsert\s+into\s+(?:"?\w+"?\s*\.\s*)?"?audit_logs\b/i
]

function insertsIntoAuditLogs(source: string): boolean {
  return INSERT_PATTERNS.some((pattern) => pattern.test(source))
}

function collectSourceFiles(directory: string, files: string[]): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = join(directory, entry.name)

    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name) || SKIPPED_PATHS.has(toRepoPath(absolutePath))) {
        continue
      }

      collectSourceFiles(absolutePath, files)
      continue
    }

    if (SOURCE_FILE.test(entry.name)) files.push(absolutePath)
  }
}

function toRepoPath(absolutePath: string): string {
  return relative(repoRoot, absolutePath).split("\\").join("/")
}

describe("one audit writer", () => {
  test("no file outside lib/audit inserts into audit_logs", () => {
    const files: string[] = []

    for (const root of SCANNED_ROOTS) collectSourceFiles(join(repoRoot, root), files)

    const writers = files
      .filter((file) => insertsIntoAuditLogs(readFileSync(file, "utf8")))
      .map(toRepoPath)
      .filter((path) => !ALLOWED_FILES.has(path))

    expect(files.length).toBeGreaterThan(100)
    expect(writers).toEqual([])
  })

  test("recognises an insert into audit_logs however it is spelt", () => {
    const spellings = [
      "await database.insert(auditLogs).values(row)",
      "await tx.insert( schema.auditLogs ).values(row)",
      "await client`INSERT INTO audit_logs (event) VALUES (${event})`",
      'await client.unsafe(\'insert into "public"."audit_logs" (event) values ($1)\')',
      "sql`INSERT INTO public.audit_logs (event) VALUES ('x')`"
    ]

    expect(spellings.filter((spelling) => !insertsIntoAuditLogs(spelling))).toEqual([])
  })

  test("leaves reads and other tables alone", () => {
    const reads = [
      "await database.select().from(auditLogs)",
      "await database.insert(activityLogs).values(row)",
      "SELECT metadata FROM audit_logs WHERE event = 'x'",
      "INSERT INTO audit_logs_archive (event) VALUES ('x')"
    ]

    expect(reads.filter(insertsIntoAuditLogs)).toEqual([])
  })
})
