import { expect, test } from "vitest"

import { parseAuditArgs } from "../args"

test("reads verify with its flags and every anchor it names", () => {
  expect(parseAuditArgs(["verify"])).toEqual({ data: { since: false, anchors: [], json: false } })
  expect(
    parseAuditArgs(["verify", "--since", "--anchor", "a.jsonl", "--anchor=b.remitbak", "--json"])
  ).toEqual({ data: { since: true, anchors: ["a.jsonl", "b.remitbak"], json: true } })
  expect(parseAuditArgs(["--help"])).toEqual({ help: true })
})

test("refuses a run that names no operation, another operation or an unknown option", () => {
  expect(parseAuditArgs([])).toHaveProperty("error")
  expect(parseAuditArgs(["adopt"])).toHaveProperty("error")
  expect(parseAuditArgs(["verify", "extra"])).toHaveProperty("error")
  expect(parseAuditArgs(["verify", "--force"])).toHaveProperty("error")
  expect(parseAuditArgs(["verify", "--anchor"])).toHaveProperty("error")
})
