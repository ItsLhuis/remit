import { expect, test } from "vitest"

import { parseGenerateAuditSigningKeyArgs } from "../args"

test("reads the output file and whether an existing one is kept", () => {
  expect(parseGenerateAuditSigningKeyArgs(["--output", "secrets/audit-signing.key"])).toEqual({
    data: { output: "secrets/audit-signing.key", ifMissing: false }
  })
  expect(
    parseGenerateAuditSigningKeyArgs(["--output=secrets/audit-signing.key", "--if-missing"])
  ).toEqual({ data: { output: "secrets/audit-signing.key", ifMissing: true } })
  expect(parseGenerateAuditSigningKeyArgs(["--help"])).toEqual({ help: true })
})

test("refuses a run with no output file, an unknown option or a stray argument", () => {
  expect(parseGenerateAuditSigningKeyArgs([])).toEqual({ error: "--output requires a file path." })
  expect(parseGenerateAuditSigningKeyArgs(["--output"])).toHaveProperty("error")
  expect(parseGenerateAuditSigningKeyArgs(["--output", "key", "--force"])).toHaveProperty("error")
  expect(parseGenerateAuditSigningKeyArgs(["key"])).toHaveProperty("error")
})
