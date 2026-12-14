import pkg from "@/package.json"

import { getAuditHelpText, parseAuditArgs } from "./core/auditChain/args"
import { loadCliEnvironment } from "./core/cli/bootstrap"
import { isDirectRunNamed } from "./core/cli/isDirectRun"

// Exit codes: 0 verified, 1 tampering found, 2 could not verify. A command line that cannot be
// read exits 2 as well, never 1, so a script that alerts on 1 hears only of tampering.
const CANNOT_VERIFY = 2

async function main(): Promise<void> {
  loadCliEnvironment()

  const parsed = parseAuditArgs(process.argv.slice(2))

  if ("error" in parsed) {
    console.error(parsed.error)
    console.log("")
    console.log(getAuditHelpText())
    process.exit(CANNOT_VERIFY)
  }

  if ("help" in parsed) {
    console.log(getAuditHelpText())
    process.exit(0)
  }

  // Imported only once the environment is loaded: `@/database` validates it as it loads.
  const [{ database, client }, schema, { env }, { anchorLogPath }, signingKey, verify, format] =
    await Promise.all([
      import("@/database"),
      import("@/database/schema"),
      import("@/lib/config/env"),
      import("@/lib/auditChain/anchorLog"),
      import("@/lib/auditChain/signingKey"),
      import("./core/auditChain/runVerify"),
      import("./core/auditChain/format")
    ])

  try {
    const report = await verify.runAuditVerify({
      database,
      schema,
      options: parsed.data,
      anchorLogPath: anchorLogPath(env.REMIT_DATA_DIR),
      encryptionKey: Buffer.from(env.REMIT_ENCRYPTION_KEY, "base64"),
      currentAppVersion: pkg.version,
      loadSigner: () => signingKey.loadAuditSigningKey()
    })

    console.log(
      parsed.data.json ? JSON.stringify(report, null, 2) : format.formatAuditVerifyReport(report)
    )
    process.exitCode = report.exitCode
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = CANNOT_VERIFY
  } finally {
    await client.end()
  }
}

if (isDirectRunNamed(import.meta.url, "audit")) {
  main()
}
