import { createHash } from "node:crypto"

import { describe, expect, test } from "vitest"

import {
  type AnchorEntry,
  buildAnchorLine,
  canonicalizeCheckpointBody,
  checkAnchorLog,
  type CheckpointBody,
  encodeSigningInput,
  hashAnchorLine
} from "../checkpoint"

const GENESIS = "ad95d645ec3a545eb80f01426e127d8ab2e23b363128246b25b12f2ada028192"

const CHAIN_HASH = "89ad155c33b30848ccf717fd97f0c27141c4342114fe292621c2af73ca0eff74"

const KEY_ID = "ab".repeat(32)

const PUBLIC_KEY = Buffer.alloc(32, 1).toString("base64")

const SIGNATURE = Buffer.alloc(64, 2).toString("base64")

const body: CheckpointBody = {
  format: "remit-checkpoint-v1",
  instance: GENESIS,
  streams: {
    audit: { epoch: "0", seal_no: "1", last_seq: "42", chain_hash: CHAIN_HASH, row_count: "2" }
  },
  created_at: "1765280160000000",
  key_id: KEY_ID
}

const CANONICAL_BODY = `{"created_at":"1765280160000000","format":"remit-checkpoint-v1","instance":"${GENESIS}","key_id":"${KEY_ID}","streams":{"audit":{"chain_hash":"${CHAIN_HASH}","epoch":"0","last_seq":"42","row_count":"2","seal_no":"1"}}}`

const checkpointEntry: AnchorEntry = {
  kind: "checkpoint",
  body,
  public_key: PUBLIC_KEY,
  signature: SIGNATURE
}

const forkEntry: AnchorEntry = {
  kind: "fork",
  body: { restored_seal_no: "1", superseded_seal_no: "5" },
  public_key: PUBLIC_KEY,
  signature: SIGNATURE
}

const keyResetEntry: AnchorEntry = {
  kind: "key_reset",
  body: { key_id: KEY_ID },
  public_key: PUBLIC_KEY,
  signature: SIGNATURE
}

describe("checkpoint body", () => {
  test("it should serialize the body with its keys sorted and no whitespace", () => {
    expect(canonicalizeCheckpointBody(body)).toBe(CANONICAL_BODY)
  })

  test("it should refuse a body outside the format", () => {
    const refused: unknown[] = [
      { ...body, extra: "1" },
      { ...body, streams: { ...body.streams, ledger: body.streams.audit } },
      { ...body, streams: { audit: { ...body.streams.audit, seal_no: 1 } } },
      { ...body, streams: { audit: { ...body.streams.audit, last_seq: "042" } } },
      { ...body, instance: GENESIS.toUpperCase() },
      { ...body, format: "remit-checkpoint-v2" }
    ]

    for (const candidate of refused) {
      expect(() => canonicalizeCheckpointBody(candidate as CheckpointBody)).toThrow()
    }
  })

  test("it should accept an audit stream whose head seal holds no rows", () => {
    const emptyHead = { ...body, streams: { audit: { ...body.streams.audit, last_seq: null } } }

    expect(canonicalizeCheckpointBody(emptyHead)).toContain('"last_seq":null')
  })
})

describe("signing input", () => {
  test("it should frame the domain tag, the format version, the kind and the canonical body", () => {
    const handBuilt = Buffer.concat([
      framed(0x01, "remit-evidence-signature"),
      framed(0x02, "1"),
      framed(0x01, "checkpoint"),
      framed(0x01, CANONICAL_BODY)
    ])

    expect(encodeSigningInput("checkpoint", body).equals(handBuilt)).toBe(true)
  })

  test("it should bind the kind, so one body signs differently as a checkpoint and as a fork", () => {
    const asCheckpoint = encodeSigningInput("checkpoint", body)

    expect(asCheckpoint.equals(encodeSigningInput("fork", body))).toBe(false)
  })

  test("it should refuse to frame a checkpoint whose body is outside the format", () => {
    expect(() => encodeSigningInput("checkpoint", { ...body, key_id: "short" })).toThrow()
  })
})

describe("anchor log", () => {
  test("it should write the first line as canonical JSON naming no predecessor", () => {
    const line = buildAnchorLine(checkpointEntry, null)

    expect(line).toBe(
      `{"body":${CANONICAL_BODY},"kind":"checkpoint","prev":null,"public_key":"${PUBLIC_KEY}","signature":"${SIGNATURE}"}`
    )
    expect(hashAnchorLine(line)).toBe(
      createHash("sha256").update(Buffer.from(line, "utf8")).digest("hex")
    )
    expect(hashAnchorLine(line)).toBe(
      "3f8f177c7b181d70154e8f63a652a8aab27839d8a962e7d708614334bfe260b0"
    )
  })

  test("it should name the SHA-256 of the previous line in the next", () => {
    const first = buildAnchorLine(checkpointEntry, null)

    const second = JSON.parse(buildAnchorLine(forkEntry, first)) as { prev: string }

    expect(second.prev).toBe(hashAnchorLine(first))
  })

  test("it should find a log of linked lines intact and return them parsed", () => {
    const lines = buildLog()

    const check = checkAnchorLog(lines)

    expect(check).toEqual({
      intact: true,
      lines: [
        { ...checkpointEntry, prev: null },
        { ...forkEntry, prev: hashAnchorLine(lines[0] ?? "") },
        { ...keyResetEntry, prev: hashAnchorLine(lines[1] ?? "") }
      ]
    })
  })

  test("it should find an empty log intact", () => {
    expect(checkAnchorLog([])).toEqual({ intact: true, lines: [] })
  })

  test("it should report the first line whose link a change broke", () => {
    const [first = "", second = "", third = ""] = buildLog()
    const editedFirst = first.replace('"epoch":"0"', '"epoch":"1"')

    expect(checkAnchorLog([editedFirst, second, third])).toEqual({ intact: false, brokenAt: 1 })
    expect(checkAnchorLog([second, third])).toEqual({ intact: false, brokenAt: 0 })
    expect(checkAnchorLog([first, third])).toEqual({ intact: false, brokenAt: 1 })
    expect(checkAnchorLog([first, third, second])).toEqual({ intact: false, brokenAt: 1 })
  })

  test("it should report a line that is not an anchor line, even one naming its predecessor", () => {
    const [first = "", second = ""] = buildLog()
    const unknownKind = JSON.stringify({ kind: "note", prev: hashAnchorLine(second) })

    expect(checkAnchorLog([first, second, "{"])).toEqual({ intact: false, brokenAt: 2 })
    expect(checkAnchorLog([first, second, unknownKind])).toEqual({ intact: false, brokenAt: 2 })
  })

  test("it should refuse to write a line whose signature is not an Ed25519 signature", () => {
    const entry = { ...checkpointEntry, signature: Buffer.alloc(63).toString("base64") }

    expect(() => buildAnchorLine(entry, null)).toThrow()
  })
})

function buildLog(): string[] {
  const first = buildAnchorLine(checkpointEntry, null)
  const second = buildAnchorLine(forkEntry, first)

  return [first, second, buildAnchorLine(keyResetEntry, second)]
}

function framed(type: number, payload: string): Buffer {
  const bytes = Buffer.from(payload, "utf8")
  const length = Buffer.alloc(4)

  length.writeUInt32BE(bytes.length)

  return Buffer.concat([Buffer.from([type]), length, bytes])
}
