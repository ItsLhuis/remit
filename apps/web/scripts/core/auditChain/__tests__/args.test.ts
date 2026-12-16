import { expect, test } from "vitest"

import { parseAuditArgs } from "../args"

test("reads verify with its flags and every anchor it names", () => {
  expect(parseAuditArgs(["verify"])).toEqual({
    data: { operation: "verify", options: { since: false, anchors: [], json: false } }
  })
  expect(
    parseAuditArgs(["verify", "--since", "--anchor", "a.jsonl", "--anchor=b.remitbak", "--json"])
  ).toEqual({
    data: {
      operation: "verify",
      options: { since: true, anchors: ["a.jsonl", "b.remitbak"], json: true }
    }
  })
  expect(parseAuditArgs(["--help"])).toEqual({ help: true })
})

test("reads adopt, and rotate-key with or without --lost", () => {
  expect(parseAuditArgs(["adopt"])).toEqual({ data: { operation: "adopt" } })
  expect(parseAuditArgs(["rotate-key"])).toEqual({
    data: { operation: "rotate-key", lost: false }
  })
  expect(parseAuditArgs(["rotate-key", "--lost"])).toEqual({
    data: { operation: "rotate-key", lost: true }
  })
})

test("refuses a run that names no operation, another operation, an option of another operation or an unknown option", () => {
  expect(parseAuditArgs([])).toHaveProperty("error")
  expect(parseAuditArgs(["seal"])).toHaveProperty("error")
  expect(parseAuditArgs(["verify", "extra"])).toHaveProperty("error")
  expect(parseAuditArgs(["verify", "--force"])).toHaveProperty("error")
  expect(parseAuditArgs(["verify", "--anchor"])).toHaveProperty("error")
  expect(parseAuditArgs(["verify", "--lost"])).toHaveProperty("error")
  expect(parseAuditArgs(["adopt", "--json"])).toHaveProperty("error")
  expect(parseAuditArgs(["rotate-key", "--since"])).toHaveProperty("error")
})
