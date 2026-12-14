import { parseArgs } from "node:util"

import chalk from "chalk"

export type AuditVerifyOptions = {
  since: boolean
  anchors: string[]
  json: boolean
}

export type AuditArgsResult = { data: AuditVerifyOptions } | { help: true } | { error: string }

// `verify` is the only operation today; `adopt` and `rotate-key` join it under `remit:audit`.
export function parseAuditArgs(args: string[]): AuditArgsResult {
  let parsed: {
    values: { since: boolean; anchor?: string[]; json: boolean; help: boolean }
    positionals: string[]
  }

  try {
    parsed = parseArgs({
      args,
      options: {
        since: { type: "boolean", default: false },
        anchor: { type: "string", multiple: true },
        json: { type: "boolean", default: false },
        help: { type: "boolean", default: false }
      },
      strict: true,
      allowPositionals: true
    })
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid arguments." }
  }

  const { values, positionals } = parsed

  if (values.help) return { help: true }

  if (positionals.length !== 1 || positionals[0] !== "verify") {
    return { error: "Name the operation: pnpm remit:audit verify." }
  }

  return { data: { since: values.since, anchors: values.anchor ?? [], json: values.json } }
}

export function getAuditHelpText(): string {
  const command = chalk.bold("pnpm remit:audit verify")
  const option = (value: string) => chalk.cyan(value)
  const heading = (value: string) => chalk.bold(value)
  const optionLine = (flag: string, description: string) =>
    `  ${option(flag.padEnd(26))} ${description}`

  return [
    heading("Usage"),
    `  ${command} ${option("[--since]")} ${option("[--anchor <archive|file>]...")} ${option("[--json]")} ${option("[--help]")}`,
    "",
    heading("Purpose"),
    "  Recompute every audit row hash, seal and chain link, check every checkpoint signature and",
    "  the signing keys, and compare the database with the anchor log in REMIT_DATA_DIR/audit.",
    "  A verified run takes a signed checkpoint, which needs REMIT_AUDIT_SIGNING_KEY_FILE.",
    "",
    heading("Options"),
    optionLine(
      "--since",
      "Recompute only the seals after the newest checkpoint the anchor log holds."
    ),
    optionLine(
      "--anchor <archive|file>",
      "Also compare against a copy of anchor lines or a .remitbak archive. Repeatable."
    ),
    optionLine("--json", "Print the report as JSON instead of a summary."),
    optionLine("--help", "Print this help text."),
    "",
    heading("Exit codes"),
    "  0 verified, 1 tampering found, 2 could not verify (including an invalid command line)."
  ].join("\n")
}
