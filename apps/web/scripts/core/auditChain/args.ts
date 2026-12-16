import { parseArgs } from "node:util"

import chalk from "chalk"

export type AuditVerifyOptions = {
  since: boolean
  anchors: string[]
  json: boolean
}

export type AuditCommand =
  | { operation: "verify"; options: AuditVerifyOptions }
  | { operation: "adopt" }
  | { operation: "rotate-key"; lost: boolean }

export type AuditArgsResult = { data: AuditCommand } | { help: true } | { error: string }

type ParsedValues = {
  since: boolean
  anchor?: string[]
  json: boolean
  lost: boolean
  help: boolean
}

const OPERATIONS = ["verify", "adopt", "rotate-key"] as const

export function parseAuditArgs(args: string[]): AuditArgsResult {
  let parsed: { values: ParsedValues; positionals: string[] }

  try {
    parsed = parseArgs({
      args,
      options: {
        since: { type: "boolean", default: false },
        anchor: { type: "string", multiple: true },
        json: { type: "boolean", default: false },
        lost: { type: "boolean", default: false },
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

  const [operation] = positionals

  if (positionals.length !== 1 || !isOperation(operation)) {
    return { error: `Name one operation: pnpm remit:audit ${OPERATIONS.join(" | ")}.` }
  }

  const usesVerifyOptions = values.since || values.anchor !== undefined || values.json

  if (operation !== "verify" && usesVerifyOptions) {
    return { error: "--since, --anchor and --json apply only to verify." }
  }

  if (operation !== "rotate-key" && values.lost) {
    return { error: "--lost applies only to rotate-key." }
  }

  switch (operation) {
    case "verify":
      return {
        data: {
          operation,
          options: { since: values.since, anchors: values.anchor ?? [], json: values.json }
        }
      }
    case "adopt":
      return { data: { operation } }
    case "rotate-key":
      return { data: { operation, lost: values.lost } }
  }
}

export function getAuditHelpText(): string {
  const command = (value: string) => chalk.bold(`pnpm remit:audit ${value}`)
  const option = (value: string) => chalk.cyan(value)
  const heading = (value: string) => chalk.bold(value)
  const optionLine = (flag: string, description: string) =>
    `  ${option(flag.padEnd(26))} ${description}`

  return [
    heading("Usage"),
    `  ${command("verify")} ${option("[--since]")} ${option("[--anchor <archive|file>]...")} ${option("[--json]")}`,
    `  ${command("adopt")}`,
    `  ${command("rotate-key")} ${option("[--lost]")}`,
    "",
    heading("Purpose"),
    "  verify      Recompute every audit row hash, seal and chain link, check every checkpoint",
    "              signature and the signing keys, and compare the database with the anchor log in",
    "              REMIT_DATA_DIR/audit. A verified run takes a signed checkpoint.",
    "  adopt       After the database moved to another cluster and the sealer stopped, verify, then",
    "              start a new epoch of the chain on this cluster and take a checkpoint.",
    "  rotate-key  Replace the signing key: the current key signs a checkpoint that endorses the",
    "              new one, then the new key replaces the file REMIT_AUDIT_SIGNING_KEY_FILE names.",
    "              Restart the worker afterwards: it reads the key only when it starts.",
    "",
    "  Signing needs REMIT_AUDIT_SIGNING_KEY_FILE: run these in the worker container.",
    "",
    heading("Options"),
    optionLine(
      "--since",
      "verify: recompute only the seals after the newest checkpoint the anchor log holds."
    ),
    optionLine(
      "--anchor <archive|file>",
      "verify: also compare against a copy of anchor lines or a .remitbak archive. Repeatable."
    ),
    optionLine("--json", "verify: print the report as JSON instead of a summary."),
    optionLine(
      "--lost",
      "rotate-key: the key file is gone or damaged. Write a new key that nothing endorses, with a key_reset line verify reports as a warning."
    ),
    optionLine("--help", "Print this help text."),
    "",
    heading("Exit codes"),
    "  verify: 0 verified, 1 tampering found, 2 could not verify.",
    "  adopt: 0 adopted, 1 verify found tampering, 2 nothing adopted for another reason.",
    "  rotate-key: 0 the key was replaced, 2 it was not.",
    "  An invalid command line exits 2."
  ].join("\n")
}

function isOperation(value: string | undefined): value is (typeof OPERATIONS)[number] {
  return OPERATIONS.some((operation) => operation === value)
}
