import { AuditSigningKeyError, createAuditSigningKeyFile } from "@/lib/auditChain/signingKey"

import { computeKeyId } from "@/features/auditChain/services"

import {
  getGenerateAuditSigningKeyHelpText,
  parseGenerateAuditSigningKeyArgs
} from "./core/auditSigningKey/args"
import { isDirectRunNamed } from "./core/cli/isDirectRun"

// Prints the key id, never the key: the seed goes only into the file, which nothing else is shown.
async function main(): Promise<void> {
  const parsed = parseGenerateAuditSigningKeyArgs(process.argv.slice(2))

  if ("error" in parsed) {
    console.error(parsed.error)
    console.log("")
    console.log(getGenerateAuditSigningKeyHelpText())
    process.exit(1)
  }

  if ("help" in parsed) {
    console.log(getGenerateAuditSigningKeyHelpText())
    process.exit(0)
  }

  try {
    const file = await createAuditSigningKeyFile(parsed.data.output, {
      keepExisting: parsed.data.ifMissing
    })

    console.log(
      file.created
        ? `Wrote a new audit signing key to ${file.path}`
        : `Kept the existing audit signing key at ${file.path}`
    )
    console.log(`Key id: ${computeKeyId(file.key.publicKey)}`)
    process.exit(0)
  } catch (error) {
    console.error(error instanceof AuditSigningKeyError ? error.message : error)
    process.exit(1)
  }
}

if (isDirectRunNamed(import.meta.url, "generate-audit-signing-key")) {
  main()
}
