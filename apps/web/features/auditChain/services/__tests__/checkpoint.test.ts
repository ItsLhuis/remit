import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto"

import { describe, expect, test } from "vitest"

import {
  type AnchorEntry,
  buildAnchorLine,
  canonicalizeCheckpointBody,
  checkAnchorLog,
  type CheckpointBody,
  type CheckpointSigner,
  computeKeyId,
  encodeSigningInput,
  explainsCheckpoint,
  type ForkBody,
  hashAnchorLine,
  isCheckpointDue,
  parseCheckpointBody,
  parseCheckpointEntry,
  signCheckpoint,
  signFork,
  signKeyReset,
  verifyAnchorStatementSignature,
  verifyCheckpointSignature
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

const forkBody: ForkBody = {
  format: "remit-fork-v1",
  instance: GENESIS,
  restored: { seal_no: "1", chain_hash: CHAIN_HASH },
  superseded: { seal_no: "5", chain_hash: "cd".repeat(32) },
  epoch: "1",
  seal_no: "3",
  snapshot: "/data/backups/snapshot.pre-restore.remitbak",
  key_id: KEY_ID,
  created_at: "1765280160000000"
}

const forkEntry: AnchorEntry = {
  kind: "fork",
  body: forkBody,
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

describe("checkpoint schedule", () => {
  const FIFTEEN_MINUTES_MICROS = 15n * 60n * 1_000_000n
  const lastCheckpoint = { sealNo: "4", createdAtMicros: "1765280160000000" }
  const at = (elapsedMicros: bigint) =>
    String(BigInt(lastCheckpoint.createdAtMicros) + elapsedMicros)

  test("it should take the first checkpoint as soon as a seal exists", () => {
    expect(
      isCheckpointDue({
        lastCheckpoint: null,
        headSealNo: "0",
        rowsSinceLastCheckpoint: "1",
        nowMicros: "1"
      })
    ).toBe(true)
  })

  test("it should take a checkpoint fifteen minutes after the last one", () => {
    const schedule = { lastCheckpoint, headSealNo: "5", rowsSinceLastCheckpoint: "1" }

    expect(isCheckpointDue({ ...schedule, nowMicros: at(FIFTEEN_MINUTES_MICROS - 1n) })).toBe(false)
    expect(isCheckpointDue({ ...schedule, nowMicros: at(FIFTEEN_MINUTES_MICROS) })).toBe(true)
  })

  test("it should take a checkpoint after 5,000 sealed rows, before fifteen minutes pass", () => {
    const schedule = { lastCheckpoint, headSealNo: "5", nowMicros: at(1n) }

    expect(isCheckpointDue({ ...schedule, rowsSinceLastCheckpoint: "4999" })).toBe(false)
    expect(isCheckpointDue({ ...schedule, rowsSinceLastCheckpoint: "5000" })).toBe(true)
  })

  test("it should take none while no seal is newer than the last checkpoint", () => {
    expect(
      isCheckpointDue({
        lastCheckpoint,
        headSealNo: "4",
        rowsSinceLastCheckpoint: "0",
        nowMicros: at(FIFTEEN_MINUTES_MICROS * 10n)
      })
    ).toBe(false)
  })
})

describe("signed checkpoint", () => {
  const content = {
    instance: GENESIS,
    audit: body.streams.audit,
    createdAtMicros: body.created_at
  }

  test("it should name the key by the SHA-256 of its raw public key", () => {
    expect(computeKeyId(Buffer.alloc(32, 1))).toBe(
      "72cd6e8422c407fb6d098690f1130b7ded7ec2f7f5e1d30bd9d521f015363793"
    )
    expect(() => computeKeyId(Buffer.alloc(31, 1))).toThrow(RangeError)
  })

  test("it should sign a body that verifies with the public key it names", () => {
    const { signer, rawPublicKey } = makeSigner()

    const signed = signCheckpoint(content, signer)

    expect(signed.body).toEqual({ ...body, key_id: computeKeyId(rawPublicKey) })
    expect(signed.keyId).toBe(computeKeyId(rawPublicKey))
    expect(signed.publicKey).toBe(rawPublicKey.toString("base64"))
    expect(signed.entry).toEqual({
      kind: "checkpoint",
      body: signed.body,
      public_key: signed.publicKey,
      signature: signed.signature
    })
    expect(verifyCheckpointSignature(signed.body, signed.publicKey, signed.signature)).toBe(true)
  })

  test("it should not verify a changed body, another key or a public key of the wrong size", () => {
    const signed = signCheckpoint(content, makeSigner().signer)
    const otherKey = makeSigner().rawPublicKey.toString("base64")
    const changedBody = {
      ...signed.body,
      streams: { audit: { ...signed.body.streams.audit, row_count: "3" } }
    }

    expect(verifyCheckpointSignature(changedBody, signed.publicKey, signed.signature)).toBe(false)
    expect(verifyCheckpointSignature(signed.body, otherKey, signed.signature)).toBe(false)
    expect(
      verifyCheckpointSignature(signed.body, Buffer.alloc(31).toString("base64"), signed.signature)
    ).toBe(false)
  })

  test("it should sign the key it endorses into the body, so the endorsement cannot be moved", () => {
    const { signer } = makeSigner()
    const endorsed = computeKeyId(makeSigner().rawPublicKey)

    const signed = signCheckpoint({ ...content, endorsesKeyId: endorsed }, signer)
    const withoutEndorsement = { ...signed.body }

    delete withoutEndorsement.endorses

    expect(signed.body.endorses).toBe(endorsed)
    expect(verifyCheckpointSignature(signed.body, signed.publicKey, signed.signature)).toBe(true)
    expect(verifyCheckpointSignature(withoutEndorsement, signed.publicKey, signed.signature)).toBe(
      false
    )
    expect(signCheckpoint(content, signer).body).not.toHaveProperty("endorses")
  })

  test("it should not verify a body that names another key, even when the signature checks out", () => {
    const { signer, rawPublicKey } = makeSigner()
    const misnamed = { ...body, key_id: computeKeyId(makeSigner().rawPublicKey) }
    const signature = signer.sign(encodeSigningInput("checkpoint", misnamed)).toString("base64")

    expect(verifyCheckpointSignature(misnamed, rawPublicKey.toString("base64"), signature)).toBe(
      false
    )
  })
})

describe("fork and key_reset signatures", () => {
  test("it should verify a statement under the key that signed it, and nothing else", () => {
    const { signer, rawPublicKey } = makeSigner()
    const statement = { restored_seal_no: "1" }
    const publicKey = rawPublicKey.toString("base64")
    const signature = signer.sign(encodeSigningInput("fork", statement)).toString("base64")

    expect(verifyAnchorStatementSignature("fork", statement, publicKey, signature)).toBe(true)
    expect(verifyAnchorStatementSignature("key_reset", statement, publicKey, signature)).toBe(false)
    expect(
      verifyAnchorStatementSignature(
        "fork",
        statement,
        Buffer.alloc(31).toString("base64"),
        signature
      )
    ).toBe(false)
    expect(verifyAnchorStatementSignature("fork", { ratio: 0.5 }, publicKey, signature)).toBe(false)
  })

  test("it should sign a key_reset under the key it introduces, naming that key and the chain", () => {
    const { signer, rawPublicKey } = makeSigner()

    const entry = signKeyReset({ instance: GENESIS, createdAtMicros: "1765280160000000" }, signer)

    expect(entry).toMatchObject({
      kind: "key_reset",
      body: {
        format: "remit-key-reset-v1",
        instance: GENESIS,
        key_id: computeKeyId(rawPublicKey),
        created_at: "1765280160000000"
      },
      public_key: rawPublicKey.toString("base64")
    })
    expect(
      verifyAnchorStatementSignature("key_reset", entry.body, entry.public_key, entry.signature)
    ).toBe(true)
  })
})

describe("fork lines", () => {
  test("it should sign the restored and superseded checkpoints, the epoch and the snapshot under the instance's key", () => {
    const { signer, rawPublicKey } = makeSigner()

    const entry = signFork(
      {
        instance: GENESIS,
        restored: forkBody.restored,
        superseded: forkBody.superseded,
        epoch: "1",
        sealNo: "3",
        snapshot: forkBody.snapshot,
        createdAtMicros: forkBody.created_at
      },
      signer
    )

    expect(entry).toMatchObject({
      kind: "fork",
      body: { ...forkBody, key_id: computeKeyId(rawPublicKey) }
    })
    expect(
      verifyAnchorStatementSignature("fork", entry.body, entry.public_key, entry.signature)
    ).toBe(true)
    expect(checkAnchorLog([buildAnchorLine(entry, null)]).intact).toBe(true)
  })

  test("it should explain only the checkpoints past the restored one, up to the superseded one", () => {
    const atSeal = (sealNo: string) => ({
      ...body,
      streams: { audit: { ...body.streams.audit, seal_no: sealNo } }
    })

    expect(
      ["1", "2", "5", "6"].map((sealNo) => explainsCheckpoint(forkBody, atSeal(sealNo)))
    ).toEqual([false, true, true, false])
  })

  test("it should explain from the restore's first seal when the archive carried no checkpoint", () => {
    const unanchored = { ...forkBody, restored: null }
    const atSeal = (sealNo: string) => ({
      ...body,
      streams: { audit: { ...body.streams.audit, seal_no: sealNo } }
    })

    expect(["2", "3", "5"].map((sealNo) => explainsCheckpoint(unanchored, atSeal(sealNo)))).toEqual(
      [false, true, true]
    )
  })

  test("it should not read a fork line whose body is outside the format", () => {
    const line = buildAnchorLine(forkEntry, null).replace('"epoch":"1"', '"epoch":"one"')

    expect(checkAnchorLog([line])).toEqual({ intact: false, brokenAt: 0 })
  })
})

describe("stored checkpoint bodies", () => {
  test("it should read back a body in the format and refuse one outside it", () => {
    expect(parseCheckpointBody(body)).toEqual(body)
    expect(parseCheckpointBody({ ...body, format: "remit-checkpoint-v2" })).toBeNull()
  })

  test("it should read back a signed checkpoint as an archive carries it, and refuse a malformed one", () => {
    expect(parseCheckpointEntry(checkpointEntry)).toEqual(checkpointEntry)
    expect(parseCheckpointEntry({ ...checkpointEntry, public_key: "short" })).toBeNull()
    expect(parseCheckpointEntry({ ...checkpointEntry, kind: "fork" })).toBeNull()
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

function makeSigner(): { signer: CheckpointSigner; rawPublicKey: Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const rawPublicKey = rawEd25519PublicKey(publicKey)

  return {
    signer: { publicKey: rawPublicKey, sign: (message) => sign(null, message, privateKey) },
    rawPublicKey
  }
}

function rawEd25519PublicKey(publicKey: KeyObject): Buffer {
  return Buffer.from(publicKey.export({ format: "jwk" }).x ?? "", "base64url")
}
