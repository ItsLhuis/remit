import pkg from "@/package.json"

import { type AuditCommand, getAuditHelpText, parseAuditArgs } from "./core/auditChain/args"
import { loadCliEnvironment } from "./core/cli/bootstrap"
import { isDirectRunNamed } from "./core/cli/isDirectRun"

// Exit codes: verify exits 0 verified, 1 tampering found, 2 could not verify; adopt 0 adopted, 1
// tampering found, 2 nothing adopted otherwise; rotate-key 0 replaced, 2 not. A command line that
// cannot be read, and a run an error stops, exit 2 as well, never 1, so a script that alerts on 1
// hears only of tampering.
const NOT_DONE = 2

async function main(): Promise<void> {
  loadCliEnvironment()

  const parsed = parseAuditArgs(process.argv.slice(2))

  if ("error" in parsed) {
    console.error(parsed.error)
    console.log("")
    console.log(getAuditHelpText())
    process.exit(NOT_DONE)
  }

  if ("help" in parsed) {
    console.log(getAuditHelpText())
    process.exit(0)
  }

  // Imported only once the environment is loaded: `@/database` validates it as it loads.
  const { client } = await import("@/database")

  try {
    process.exitCode = await run(parsed.data)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = NOT_DONE
  } finally {
    await client.end()
  }
}

async function run(command: AuditCommand): Promise<number> {
  const [{ database }, schema, { env }, { anchorLogPath }, signingKey, format] = await Promise.all([
    import("@/database"),
    import("@/database/schema"),
    import("@/lib/config/env"),
    import("@/lib/auditChain/anchorLog"),
    import("@/lib/auditChain/signingKey"),
    import("./core/auditChain/format")
  ])
  const shared = {
    database,
    schema,
    anchorLogPath: anchorLogPath(env.REMIT_AUDIT_DIR),
    encryptionKey: Buffer.from(env.REMIT_ENCRYPTION_KEY, "base64"),
    currentAppVersion: pkg.version
  }

  switch (command.operation) {
    case "verify": {
      const { runAuditVerify } = await import("./core/auditChain/runVerify")
      const report = await runAuditVerify({
        ...shared,
        options: command.options,
        loadSigner: () => signingKey.loadAuditSigningKey()
      })

      console.log(
        command.options.json
          ? JSON.stringify(report, null, 2)
          : format.formatAuditVerifyReport(report)
      )

      return report.exitCode
    }
    case "adopt": {
      const { runAuditAdopt } = await import("./core/auditChain/runAdopt")
      const report = await runAuditAdopt({
        ...shared,
        signer: await signingKey.loadAuditSigningKey()
      })

      console.log(format.formatAuditAdoptReport(report))

      return report.exitCode
    }
    case "rotate-key": {
      const { runAuditRotateKey } = await import("./core/auditChain/runRotateKey")
      const report = await runAuditRotateKey({
        lost: command.lost,
        anchorLogPath: shared.anchorLogPath
      })

      console.log(format.formatAuditRotateKeyReport(report))

      return report.exitCode
    }
  }
}

if (isDirectRunNamed(import.meta.url, "audit")) {
  main()
}
