import { fileURLToPath } from "node:url"

import { ESLint, Linter } from "eslint"

import { expect, test } from "vitest"

const repositoryRoot = fileURLToPath(new URL("../../../../../", import.meta.url))

const IMPORT_THE_LOADER = 'import { loadAuditSigningKey } from "@/lib/auditChain/signingKey"\n'

// Listed rather than derived, because the list is the guard: the web server's entry points, a
// route, a server action, the module that holds the sealing pass, a pure service and a shared
// library module may never load the key, and only the sealer's job module and the commands may.
const REFUSED = [
  "apps/web/app/(dashboard)/page.tsx",
  "apps/web/app/api/health/route.ts",
  "apps/web/proxy.ts",
  "apps/web/instrumentation.ts",
  "apps/web/features/invoices/mutations.ts",
  "apps/web/features/auditChain/systemWrites.ts",
  "apps/web/features/auditChain/services/checkpoint.ts",
  "apps/web/lib/jobs/worker.ts",
  "apps/web/components/ui/Button.tsx"
]

const ALLOWED = [
  "apps/web/features/auditChain/jobs.ts",
  "apps/web/features/auditChain/server.ts",
  "apps/web/scripts/generate-audit-signing-key.ts"
]

// The project's own `no-restricted-imports` setting for each file, as `eslint.config.mjs` resolves
// it, run alone over one import: the rest of the config needs type information this file does not
// have, and only the boundary is under test.
async function lintImport(filePath: string): Promise<string[]> {
  const eslint = new ESLint({ cwd: repositoryRoot })
  const config = (await eslint.calculateConfigForFile(filePath)) as Linter.Config
  const rule = config.rules?.["no-restricted-imports"]
  const linter = new Linter({ configType: "flat" })

  if (!rule) return []

  return linter
    .verify(IMPORT_THE_LOADER, [{ rules: { "no-restricted-imports": rule } }], "boundary.js")
    .map((message) => message.message)
}

test("importing the audit signing key loader fails lint outside the signing paths", async () => {
  const refused = await Promise.all(REFUSED.map(lintImport))
  const allowed = await Promise.all(ALLOWED.map(lintImport))

  expect(
    refused.map((messages) => messages.some((message) => message.includes("signing key")))
  ).toEqual(REFUSED.map(() => true))
  expect(allowed).toEqual(ALLOWED.map(() => []))
}, 120_000)
