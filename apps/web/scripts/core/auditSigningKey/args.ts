import { parseArgs } from "node:util"

import chalk from "chalk"

export type GenerateAuditSigningKeyOptions = {
  output: string
  ifMissing: boolean
}

export type GenerateAuditSigningKeyArgsResult =
  { data: GenerateAuditSigningKeyOptions } | { help: true } | { error: string }

export function parseGenerateAuditSigningKeyArgs(
  args: string[]
): GenerateAuditSigningKeyArgsResult {
  let values: { output?: string; "if-missing": boolean; help: boolean }

  try {
    ;({ values } = parseArgs({
      args,
      options: {
        output: { type: "string" },
        "if-missing": { type: "boolean", default: false },
        help: { type: "boolean", default: false }
      },
      strict: true,
      allowPositionals: false
    }))
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid arguments." }
  }

  if (values.help) return { help: true }
  if (!values.output) return { error: "--output requires a file path." }

  return { data: { output: values.output, ifMissing: values["if-missing"] } }
}

export function getGenerateAuditSigningKeyHelpText(): string {
  const command = chalk.bold("pnpm remit:generate-audit-signing-key")
  const option = (value: string) => chalk.cyan(value)
  const heading = (value: string) => chalk.bold(value)
  const optionLine = (flag: string, description: string) =>
    `  ${option(flag.padEnd(16))} ${description}`

  return [
    heading("Usage"),
    `  ${command} ${option("--output <file>")} ${option("[--if-missing]")} ${option("[--help]")}`,
    "",
    heading("Purpose"),
    "  Write a new Ed25519 key that signs the audit log's checkpoints, readable only by its owner,",
    "  and print its key id. Point REMIT_AUDIT_SIGNING_KEY_FILE at the file. Keep it outside the",
    "  data directory, which the web server mounts.",
    "",
    heading("Options"),
    optionLine(
      "--output <file>",
      "The key file to create. A relative path is under the workspace root."
    ),
    optionLine(
      "--if-missing",
      "Keep an existing file and print its key id instead of refusing. Never overwrites."
    ),
    optionLine("--help", "Print this help text.")
  ].join("\n")
}
