import { describe, expect, test } from "vitest"

import {
  AuditEncodingError,
  type AuditRowInput,
  canonicalizeJson,
  encodeAuditRow,
  encodeBytes,
  encodeInteger,
  encodeText,
  encodeTextArray
} from "../encoding"

// Built from code points so the RFC 8785 vectors keep their exact characters whatever an editor
// does to escapes or invisible characters in the source.
const EURO = String.fromCodePoint(0x20ac)

const DALET = String.fromCodePoint(0xfb33)

const EMOJI = String.fromCodePoint(0x1f600)

const CONTROL = String.fromCodePoint(0x80)

const O_UMLAUT = String.fromCodePoint(0xf6)

const row: AuditRowInput = {
  seq: "42",
  txId: "9007199254740993",
  createdAtMicros: "1765280096123456",
  event: "invoice.sent",
  actorType: "api_token",
  actorId: "tok_1",
  onBehalfOfType: "user",
  onBehalfOfId: "user_1",
  sessionId: null,
  authMethod: "api_token",
  actorRoles: ["owner"],
  entityId: null,
  correlationId: null,
  targetEntityType: "invoice",
  targetEntityId: "0b6f3f3e-7a51-4a43-9d3c-2f1c7e1d5a10",
  metadataJson: '{"number": "INV-7", "count": 2}',
  ipAddress: "203.0.113.9",
  userAgent: null
}

describe("item framing", () => {
  test("it should frame each value as a type byte, a big-endian length and the payload", () => {
    expect(encodeText("é").toString("hex")).toBe("0100000002c3a9")
    expect(encodeInteger("42").toString("hex")).toBe("02000000023432")
    expect(encodeTextArray([null, "a"]).toString("hex")).toBe(
      "030000000b" + "0000000000" + "010000000161"
    )
    expect(encodeBytes(Uint8Array.from([0xab])).toString("hex")).toBe("0500000001ab")
  })

  test("it should encode null, an empty string and an empty array differently", () => {
    const encodings = [
      encodeText(null),
      encodeText(""),
      encodeTextArray(null),
      encodeTextArray([]),
      encodeTextArray([""]),
      encodeTextArray([null])
    ].map((bytes) => bytes.toString("hex"))

    expect(encodings).toEqual([
      "0000000000",
      "0100000000",
      "0000000000",
      "0300000000",
      "03000000050100000000",
      "03000000050000000000"
    ])
  })

  test("it should refuse an integer that is not in its one canonical spelling", () => {
    expect(encodeInteger("0").toString("hex")).toBe("020000000130")
    expect(encodeInteger("-12").toString("hex")).toBe("02000000032d3132")

    for (const spelling of ["", "07", "-0", "+1", "1.5", "1e3", " 1"]) {
      expect(() => encodeInteger(spelling)).toThrow(AuditEncodingError)
    }
  })

  test("it should refuse text holding a lone surrogate", () => {
    expect(() => encodeText("\ud800")).toThrow(AuditEncodingError)
  })
})

describe("canonical JSON", () => {
  test("it should serialize literals and escape strings as RFC 8785 does", () => {
    const input = { string: `${EURO}$\u000f\nA'B"\\\\"/`, literals: [null, true, false] }

    expect(canonicalizeJson(input)).toBe(
      `{"literals":[null,true,false],"string":"${EURO}$\\u000f\\nA'B\\"\\\\\\\\\\"/"}`
    )
  })

  test("it should sort keys by UTF-16 code units as RFC 8785 does", () => {
    const input = Object.fromEntries([
      [EURO, "Euro Sign"],
      ["\r", "Carriage Return"],
      [DALET, "Hebrew Letter Dalet With Dagesh"],
      ["1", "One"],
      [EMOJI, "Emoji: Grinning Face"],
      [CONTROL, "Control"],
      [O_UMLAUT, "Latin Small Letter O With Diaeresis"]
    ])

    expect(canonicalizeJson(input)).toBe(
      `{"\\r":"Carriage Return","1":"One","${CONTROL}":"Control","${O_UMLAUT}":"Latin Small Letter O With Diaeresis","${EURO}":"Euro Sign","${EMOJI}":"Emoji: Grinning Face","${DALET}":"Hebrew Letter Dalet With Dagesh"}`
    )
  })

  test("it should write integers in their shortest decimal form", () => {
    expect(canonicalizeJson([0, -0, -1, 9007199254740991, -9007199254740991])).toBe(
      "[0,0,-1,9007199254740991,-9007199254740991]"
    )
  })

  test("it should refuse a value outside the audit metadata subset", () => {
    const refused: unknown[] = [
      1.5,
      2 ** 53,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      undefined,
      10n,
      new Date(0),
      new Map(),
      () => null,
      { [Symbol("key")]: 1 },
      "\udc00",
      { "\ud800": 1 },
      [1, undefined]
    ]

    for (const value of refused) {
      expect(() => canonicalizeJson(value)).toThrow(AuditEncodingError)
    }
  })
})

describe("row encoding", () => {
  test("it should frame the domain tag, the version and every v1 field in column order", () => {
    const expected = Buffer.concat([
      framed(0x01, "remit-audit-row"),
      framed(0x02, "1"),
      framed(0x02, "42"),
      framed(0x02, "9007199254740993"),
      framed(0x02, "1765280096123456"),
      framed(0x01, "invoice.sent"),
      framed(0x01, "api_token"),
      framed(0x01, "tok_1"),
      framed(0x01, "user"),
      framed(0x01, "user_1"),
      sqlNull(),
      framed(0x01, "api_token"),
      framed(0x03, framed(0x01, "owner")),
      sqlNull(),
      sqlNull(),
      framed(0x01, "invoice"),
      framed(0x01, "0b6f3f3e-7a51-4a43-9d3c-2f1c7e1d5a10"),
      framed(0x04, '{"count":2,"number":"INV-7"}'),
      framed(0x01, "203.0.113.9"),
      sqlNull()
    ])

    expect(encodeAuditRow(row, 1).equals(expected)).toBe(true)
  })

  test("it should encode no metadata, JSON null and an empty object differently", () => {
    const encodings = [null, "null", "{}"].map((metadataJson) =>
      encodeAuditRow({ ...row, metadataJson }, 1).toString("hex")
    )

    expect(new Set(encodings).size).toBe(3)
  })

  test("it should encode metadata the same whatever key order and spacing the jsonb text has", () => {
    const compact = encodeAuditRow({ ...row, metadataJson: '{"count":2,"number":"INV-7"}' }, 1)

    expect(compact.equals(encodeAuditRow(row, 1))).toBe(true)
  })

  test("it should refuse metadata text that is not JSON", () => {
    expect(() => encodeAuditRow({ ...row, metadataJson: "{" }, 1)).toThrow(AuditEncodingError)
  })

  test("it should keep integers in their canonical spelling when the metadata holds them", () => {
    const encoded = encodeAuditRow({ ...row, metadataJson: '{"a": 1, "b": -5, "c": 0}' }, 1)

    expect(encoded.includes(framed(0x04, '{"a":1,"b":-5,"c":0}'))).toBe(true)
  })

  test("it should refuse a metadata number spelled other than as its canonical integer", () => {
    for (const spelling of ["1.0", "1.00", "1e0", "-0", "01", "9007199254740992"]) {
      expect(() => encodeAuditRow({ ...row, metadataJson: `{"a": ${spelling}}` }, 1)).toThrow(
        AuditEncodingError
      )
    }
  })

  test("it should name where a non-canonical metadata number sits and never its spelling", () => {
    const metadataJson = '{"lines": [{"quantity": 1}, {"quantity": 2.0}]}'

    expect(() => encodeAuditRow({ ...row, metadataJson }, 1)).toThrow(
      'Audit encoding refused a value that spells a number non-canonically at ["lines","1","quantity"]'
    )
  })
})

// Written apart from `encoding.ts`'s own framing, so the row layout is checked against a second
// hand-built form of the bytes.
function framed(type: number, payload: string | Buffer): Buffer {
  const bytes = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload
  const length = Buffer.alloc(4)

  length.writeUInt32BE(bytes.length)

  return Buffer.concat([Buffer.from([type]), length, bytes])
}

function sqlNull(): Buffer {
  return Buffer.from("0000000000", "hex")
}
