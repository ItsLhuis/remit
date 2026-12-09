import { createHash } from "node:crypto"

import { describe, expect, test } from "vitest"

import {
  type AuditSealHeader,
  computeChainHash,
  computeGenesisHash,
  computeRowsDigest,
  hashAuditRow
} from "../chain"
import { type AuditRowInput } from "../encoding"

const fullRow: AuditRowInput = {
  seq: "42",
  txId: "9007199254740993",
  createdAtMicros: "1765280096123456",
  event: "invoice.sent",
  actorType: "api_token",
  actorId: "tok_1",
  onBehalfOfType: "user",
  onBehalfOfId: "user_1",
  sessionId: "session_1",
  authMethod: "api_token",
  actorRoles: ["owner", "accountant"],
  entityId: "5d1c0f43-1b7e-4f4b-9a55-0c0f3e9b8a21",
  correlationId: "corr_1",
  targetEntityType: "invoice",
  targetEntityId: "0b6f3f3e-7a51-4a43-9d3c-2f1c7e1d5a10",
  metadataJson: '{"number":"INV-7","count":2,"flags":{"late":false}}',
  ipAddress: "203.0.113.9",
  userAgent: "curl/8.0"
}

const sparseRow: AuditRowInput = {
  seq: "1",
  txId: "750",
  createdAtMicros: "1765280000000000",
  event: "auth.login.failed",
  actorType: "anonymous",
  actorId: null,
  onBehalfOfType: null,
  onBehalfOfId: null,
  sessionId: null,
  authMethod: null,
  actorRoles: null,
  entityId: null,
  correlationId: null,
  targetEntityType: null,
  targetEntityId: null,
  metadataJson: null,
  ipAddress: null,
  userAgent: null
}

const nonce = Buffer.from(Array.from({ length: 32 }, (_, index) => index))

const header: AuditSealHeader = {
  sealNo: "1",
  epoch: "0",
  horizon: "751",
  firstSeq: "1",
  lastSeq: "42",
  rowCount: "2",
  rowsDigest: Buffer.alloc(32, 0x11),
  sealedAtMicros: "1765280100000000"
}

describe("row hash", () => {
  test("it should pin the v1 hash of a row with every field set", () => {
    expect(hashAuditRow(fullRow, 1).toString("hex")).toBe(
      "97ef636f88e9dc8b529e90e54aa6aebbcc82687d3845bc74c9b2a397c307b1fe"
    )
  })

  test("it should pin the v1 hash of a row with every nullable field null", () => {
    expect(hashAuditRow(sparseRow, 1).toString("hex")).toBe(
      "c917a8fbcc25ddb349a3f23d929b562aff61e037c20a54bc4dd6d5bfb237a7fa"
    )
  })

  test("it should keep a v1 hash when the row read from the table carries a column added later", () => {
    const rowWithLaterColumn = { ...fullRow, legalHoldId: "hold_1", retentionClass: "long" }

    expect(hashAuditRow(rowWithLaterColumn, 1).toString("hex")).toBe(
      "97ef636f88e9dc8b529e90e54aa6aebbcc82687d3845bc74c9b2a397c307b1fe"
    )
  })

  test("it should change the hash when an empty string replaces a null", () => {
    const withEmptySession = { ...sparseRow, sessionId: "" }

    expect(hashAuditRow(withEmptySession, 1).equals(hashAuditRow(sparseRow, 1))).toBe(false)
  })
})

describe("rows digest", () => {
  test("it should hash the row hashes concatenated in the order given", () => {
    const rowHashes = [hashAuditRow(sparseRow, 1), hashAuditRow(fullRow, 1)]

    const digest = computeRowsDigest(rowHashes)

    expect(digest.toString("hex")).toBe(
      "d5d3a60bf21953a92332151b1f31875e106b60dbd511bf0498c669fb26d025ff"
    )
    expect(digest.equals(sha256(Buffer.concat(rowHashes)))).toBe(true)
    expect(digest.equals(computeRowsDigest(rowHashes.toReversed()))).toBe(false)
  })

  test("it should be the SHA-256 of nothing for an empty seal", () => {
    expect(computeRowsDigest([]).toString("hex")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    )
  })

  test("it should refuse a row hash that is not 32 bytes", () => {
    expect(() => computeRowsDigest([Buffer.alloc(31)])).toThrow(RangeError)
  })
})

describe("genesis hash", () => {
  test("it should hash the domain tag, the format version and the nonce", () => {
    const handBuilt = Buffer.from(
      "0100000013" +
        Buffer.from("remit-audit-genesis", "ascii").toString("hex") +
        "020000000131" +
        "0500000020" +
        nonce.toString("hex"),
      "hex"
    )

    const genesis = computeGenesisHash(nonce)

    expect(genesis.toString("hex")).toBe(
      "ad95d645ec3a545eb80f01426e127d8ab2e23b363128246b25b12f2ada028192"
    )
    expect(genesis.equals(sha256(handBuilt))).toBe(true)
  })

  test("it should refuse a nonce that is not 32 bytes", () => {
    expect(() => computeGenesisHash(Buffer.alloc(16))).toThrow(RangeError)
  })
})

describe("chain hash", () => {
  test("it should hash the domain tag, the previous chain hash and the seal header", () => {
    const previous = computeGenesisHash(nonce)
    const handBuilt = Buffer.from(
      "0100000010" +
        Buffer.from("remit-audit-seal", "ascii").toString("hex") +
        "020000000131" +
        "0500000020" +
        previous.toString("hex") +
        "020000000131" +
        "020000000130" +
        "0200000003373531" +
        "020000000131" +
        "02000000023432" +
        "020000000132" +
        "0500000020" +
        "11".repeat(32) +
        "0200000010" +
        Buffer.from("1765280100000000", "ascii").toString("hex"),
      "hex"
    )

    const chainHash = computeChainHash(previous, header)

    expect(chainHash.toString("hex")).toBe(
      "89ad155c33b30848ccf717fd97f0c27141c4342114fe292621c2af73ca0eff74"
    )
    expect(chainHash.equals(sha256(handBuilt))).toBe(true)
  })

  test("it should change when any header field or the previous chain hash changes", () => {
    const previous = computeGenesisHash(nonce)
    const variants: [Uint8Array, AuditSealHeader][] = [
      [Buffer.alloc(32), header],
      [previous, { ...header, sealNo: "2" }],
      [previous, { ...header, epoch: "1" }],
      [previous, { ...header, horizon: "752" }],
      [previous, { ...header, firstSeq: null }],
      [previous, { ...header, lastSeq: "43" }],
      [previous, { ...header, rowCount: "3" }],
      [previous, { ...header, rowsDigest: Buffer.alloc(32, 0x12) }],
      [previous, { ...header, sealedAtMicros: "1765280100000001" }]
    ]

    const hashes = [[previous, header] as const, ...variants].map(([chainHash, sealHeader]) =>
      computeChainHash(chainHash, sealHeader).toString("hex")
    )

    expect(new Set(hashes).size).toBe(hashes.length)
  })

  test("it should refuse a previous chain hash or rows digest that is not 32 bytes", () => {
    expect(() => computeChainHash(Buffer.alloc(33), header)).toThrow(RangeError)
    expect(() =>
      computeChainHash(Buffer.alloc(32), { ...header, rowsDigest: Buffer.alloc(0) })
    ).toThrow(RangeError)
  })
})

function sha256(bytes: Uint8Array): Buffer {
  return createHash("sha256").update(bytes).digest()
}
