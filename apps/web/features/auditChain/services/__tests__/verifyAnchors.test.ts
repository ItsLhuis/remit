import { generateKeyPairSync, sign } from "node:crypto"

import { describe, expect, test } from "vitest"

import {
  type AnchorEntry,
  buildAnchorLine,
  type CheckpointSigner,
  encodeSigningInput,
  type ForkContent,
  signCheckpoint,
  signFork
} from "../checkpoint"
import { type SealHead } from "../verify"
import {
  type AnchorSource,
  checkCheckpoints,
  type CheckpointEvidence,
  splitAnchorText,
  type StoredCheckpoint
} from "../verifyAnchors"

const INSTANCE = "aa".repeat(32)

const LOG = "anchors.jsonl"

const signer = makeSigner()

const otherSigner = makeSigner()

const heads = new Map<string, SealHead>([
  ["0", { epoch: "0", lastSeq: "2", chainHash: "01".repeat(32), cumulativeRowCount: "2" }],
  ["1", { epoch: "0", lastSeq: "4", chainHash: "02".repeat(32), cumulativeRowCount: "4" }]
])

function signHead(sealNo: "0" | "1", key: CheckpointSigner = signer, overrides = {}) {
  const head = heads.get(sealNo)

  return signCheckpoint(
    {
      instance: INSTANCE,
      audit: {
        epoch: head?.epoch ?? "0",
        seal_no: sealNo,
        last_seq: head?.lastSeq ?? null,
        chain_hash: head?.chainHash ?? "",
        row_count: head?.cumulativeRowCount ?? "0",
        ...overrides
      },
      createdAtMicros: `176528000000000${sealNo}`
    },
    key
  )
}

// The checkpoint `remit:audit rotate-key` takes: the head signed by `key`, naming the key after it.
function signEndorsement(sealNo: "0" | "1", key: CheckpointSigner, endorsed: CheckpointSigner) {
  const head = signHead(sealNo, key)

  return signCheckpoint(
    {
      instance: INSTANCE,
      audit: head.body.streams.audit,
      createdAtMicros: head.body.created_at,
      endorsesKeyId: signHead(sealNo, endorsed).keyId
    },
    key
  )
}

function stored(checkpointNo: string, signed: ReturnType<typeof signHead>): StoredCheckpoint {
  return {
    checkpointNo,
    keyId: signed.keyId,
    body: signed.body,
    signature: signed.signature
  }
}

function keyReset(key: CheckpointSigner): AnchorEntry {
  const body = { note: "key_reset" }

  return {
    kind: "key_reset",
    body,
    public_key: key.publicKey.toString("base64"),
    signature: key.sign(encodeSigningInput("key_reset", body)).toString("base64")
  }
}

// The `fork` line of a restore that kept seal 0, the checkpoint the archive carried, and superseded
// the checkpoint of seal 1, unless `overrides` says otherwise.
function fork(key: CheckpointSigner, overrides: Partial<ForkContent> = {}): AnchorEntry {
  return signFork(
    {
      instance: INSTANCE,
      restored: { seal_no: "0", chain_hash: "01".repeat(32) },
      superseded: { seal_no: "1", chain_hash: "02".repeat(32) },
      epoch: "1",
      sealNo: "1",
      snapshot: "snapshot.pre-restore.remitbak",
      createdAtMicros: "1765280000000009",
      ...overrides
    },
    key
  )
}

function logText(entries: readonly AnchorEntry[]): string {
  const lines: string[] = []

  for (const entry of entries) lines.push(buildAnchorLine(entry, lines.at(-1) ?? null))

  return lines.map((line) => `${line}\n`).join("")
}

function evidence(
  overrides: Partial<CheckpointEvidence> & { log?: string | null } = {}
): CheckpointEvidence {
  const first = signHead("0")
  const second = signHead("1")
  const anchors: AnchorSource[] = [
    {
      kind: "log",
      name: LOG,
      text: overrides.log === undefined ? logText([first.entry, second.entry]) : overrides.log
    }
  ]

  return {
    instance: INSTANCE,
    heads,
    keys: [
      { keyId: first.keyId, publicKey: first.publicKey },
      { keyId: signHead("0", otherSigner).keyId, publicKey: signHead("0", otherSigner).publicKey }
    ],
    checkpointsInOrder: [stored("0", first), stored("1", second)],
    anchors,
    ...overrides
  }
}

function found(result: ReturnType<typeof checkCheckpoints>) {
  return result.findings.map(({ code, checkpointNo, line, count }) => ({
    code,
    checkpointNo,
    line,
    count
  }))
}

describe("stored and anchored checkpoints that agree", () => {
  test("it should find nothing wrong and start since at the newest anchored head", () => {
    const result = checkCheckpoints(evidence())

    expect(result).toEqual({
      findings: [],
      anchorLines: 2,
      latestAnchored: { sealNo: "1", chainHash: "02".repeat(32) }
    })
  })
})

describe("stored checkpoints", () => {
  test("it should report a gap in the numbers, a missing key and a broken signature", () => {
    const first = signHead("0")
    const unknownKey = { ...stored("3", signHead("1")), keyId: "ff".repeat(32) }
    const forged = { ...stored("4", signHead("1")), signature: signHead("0").signature }
    const outOfFormat = { ...stored("5", signHead("1")), body: null }
    const result = checkCheckpoints(
      evidence({ checkpointsInOrder: [stored("0", first), unknownKey, forged, outOfFormat] })
    )

    expect(found(result)).toEqual([
      { code: "checkpoint_missing", checkpointNo: "1", line: null, count: 2 },
      { code: "checkpoint_key_missing", checkpointNo: "3", line: null, count: null },
      { code: "checkpoint_signature_invalid", checkpointNo: "4", line: null, count: null },
      { code: "checkpoint_signature_invalid", checkpointNo: "5", line: null, count: null }
    ])
  })

  test("it should report a key the anchor log never trusted, and every head that disagrees", () => {
    const checkpoints = [
      stored("0", signHead("0", otherSigner)),
      stored("1", signHead("1", signer, { chain_hash: "09".repeat(32) })),
      stored("2", signHead("1", signer, { row_count: "9" })),
      stored("3", signHead("0", signer, { seal_no: "7" }))
    ]
    const result = checkCheckpoints(
      evidence({ checkpointsInOrder: checkpoints, log: logText([signHead("0").entry]) })
    )

    expect(found(result).map(({ code, checkpointNo }) => ({ code, checkpointNo }))).toEqual([
      { code: "checkpoint_missing", checkpointNo: null },
      { code: "checkpoint_key_untrusted", checkpointNo: "0" },
      { code: "checkpoint_seal_mismatch", checkpointNo: "1" },
      { code: "checkpoint_row_count_mismatch", checkpointNo: "2" },
      { code: "checkpoint_seal_absent", checkpointNo: "3" }
    ])
  })

  test("it should report a checkpoint of another chain", () => {
    const result = checkCheckpoints(evidence({ instance: "bb".repeat(32) }))

    expect(result.findings.map((finding) => finding.code)).toEqual([
      "checkpoint_instance_mismatch",
      "checkpoint_instance_mismatch",
      "checkpoint_instance_mismatch",
      "checkpoint_instance_mismatch"
    ])
  })
})

describe("anchored checkpoints", () => {
  test("it should report a database that predates an anchored checkpoint", () => {
    const result = checkCheckpoints(
      evidence({
        heads: new Map([...heads].filter(([sealNo]) => sealNo === "0")),
        checkpointsInOrder: [stored("0", signHead("0"))]
      })
    )

    expect(found(result)).toEqual([
      { code: "database_rolled_back", checkpointNo: null, line: 2, count: null }
    ])
  })

  test("it should accept checkpoints a trusted fork line supersedes, as a warning", () => {
    const result = checkCheckpoints(
      evidence({
        heads: new Map([...heads].filter(([sealNo]) => sealNo === "0")),
        checkpointsInOrder: [stored("0", signHead("0"))],
        log: logText([signHead("0").entry, signHead("1").entry, fork(signer)])
      })
    )

    expect(found(result)).toEqual([
      { code: "anchor_forked", checkpointNo: null, line: 3, count: 1 }
    ])
    expect(result.latestAnchored).toEqual({ sealNo: "0", chainHash: "01".repeat(32) })
  })

  test("it should not let a fork explain a checkpoint it says the restore kept", () => {
    const keptBoth = fork(signer, { restored: { seal_no: "1", chain_hash: "02".repeat(32) } })
    const result = checkCheckpoints(
      evidence({
        heads: new Map([...heads].filter(([sealNo]) => sealNo === "0")),
        checkpointsInOrder: [stored("0", signHead("0"))],
        log: logText([signHead("0").entry, signHead("1").entry, keptBoth])
      })
    )

    expect(found(result)).toEqual([
      { code: "database_rolled_back", checkpointNo: null, line: 2, count: null }
    ])
  })

  test("it should not let a fork explain a checkpoint anchored after it", () => {
    const result = checkCheckpoints(
      evidence({
        heads: new Map([...heads].filter(([sealNo]) => sealNo === "0")),
        checkpointsInOrder: [stored("0", signHead("0"))],
        log: logText([signHead("0").entry, fork(signer), signHead("1").entry])
      })
    )

    expect(found(result)).toEqual([
      { code: "database_rolled_back", checkpointNo: null, line: 3, count: null }
    ])
  })

  test("it should report a key change with no key_reset line, and a fork its key cannot sign", () => {
    const result = checkCheckpoints(
      evidence({
        log: logText([
          signHead("0").entry,
          signHead("1", otherSigner).entry,
          signHead("1", otherSigner).entry,
          fork(otherSigner)
        ])
      })
    )

    expect(found(result)).toEqual([
      { code: "anchor_key_unendorsed", checkpointNo: null, line: 2, count: null }
    ])
  })

  test("it should trust a key a checkpoint signed by a trusted key endorses, with no finding", () => {
    const endorsing = signEndorsement("0", signer, otherSigner)
    const second = signHead("1", otherSigner)
    const result = checkCheckpoints(
      evidence({
        checkpointsInOrder: [stored("0", endorsing), stored("1", second)],
        log: logText([endorsing.entry, second.entry])
      })
    )

    expect(found(result)).toEqual([])
    expect(result.latestAnchored).toEqual({ sealNo: "1", chainHash: "02".repeat(32) })
  })

  test("it should not trust a key an untrusted key endorses", () => {
    const thirdSigner = makeSigner()
    const result = checkCheckpoints(
      evidence({
        log: logText([
          signHead("0").entry,
          signEndorsement("0", otherSigner, thirdSigner).entry,
          signHead("1", thirdSigner).entry
        ])
      })
    )

    expect(found(result)).toEqual([
      { code: "anchor_key_unendorsed", checkpointNo: null, line: 2, count: null },
      { code: "anchor_key_unendorsed", checkpointNo: null, line: 3, count: null }
    ])
  })

  test("it should trust a key a key_reset line introduces, as a warning", () => {
    const second = signHead("1", otherSigner)
    const result = checkCheckpoints(
      evidence({
        checkpointsInOrder: [stored("0", signHead("0")), stored("1", second)],
        log: logText([signHead("0").entry, keyReset(otherSigner), second.entry])
      })
    )

    expect(found(result)).toEqual([
      { code: "anchor_key_reset", checkpointNo: null, line: 2, count: null }
    ])
  })

  test("it should report an anchored key the database does not hold, once", () => {
    const result = checkCheckpoints(
      evidence({
        keys: [],
        checkpointsInOrder: [],
        log: logText([signHead("0").entry, signHead("1").entry])
      })
    )

    expect(found(result)).toEqual([
      { code: "anchor_key_missing", checkpointNo: null, line: 1, count: null }
    ])
  })

  test("it should report lines whose signature fails", () => {
    const forged = { ...signHead("1").entry, signature: signHead("0").signature }
    const signedFork = fork(signer)
    const forgedFork = {
      ...signedFork,
      body: { ...signedFork.body, snapshot: "elsewhere.remitbak" }
    } as AnchorEntry
    const result = checkCheckpoints(
      evidence({ log: logText([signHead("0").entry, forged, forgedFork]) })
    )

    expect(found(result)).toEqual([
      { code: "anchor_signature_invalid", checkpointNo: null, line: 2, count: null },
      { code: "anchor_signature_invalid", checkpointNo: null, line: 3, count: null }
    ])
  })
})

describe("the anchor log itself", () => {
  test("it should report a broken link and still use the lines before it", () => {
    const text = logText([signHead("0").entry, signHead("1").entry])
    const [first, second] = text.split("\n")
    const result = checkCheckpoints(
      evidence({
        log: `${first}\n${second?.replace(/"prev":"[0-9a-f]+"/, `"prev":"${"0".repeat(64)}"`)}\n`
      })
    )

    expect(found(result)).toEqual([
      { code: "anchor_log_broken", checkpointNo: null, line: 2, count: null }
    ])
    expect(result.latestAnchored?.sealNo).toBe("0")
  })

  test("it should report a torn last line and a log missing while checkpoints exist", () => {
    const torn = checkCheckpoints(
      evidence({ log: `${logText([signHead("0").entry, signHead("1").entry])}{"kind":` })
    )
    const missing = checkCheckpoints(evidence({ log: null }))

    expect(found(torn)).toEqual([
      { code: "anchor_log_torn", checkpointNo: null, line: 3, count: null }
    ])
    expect(found(missing)).toEqual([
      { code: "anchor_log_missing", checkpointNo: null, line: null, count: null }
    ])
  })

  test("it should compare an archive's checkpoint with the chain, as a log of one line", () => {
    const base = evidence()
    const archive = (name: string, sealNo: "0" | "1"): AnchorSource => ({
      kind: "archive",
      name,
      checkpoint: signHead(sealNo).entry
    })
    const result = checkCheckpoints({
      ...base,
      heads: new Map([...heads].filter(([sealNo]) => sealNo === "0")),
      checkpointsInOrder: [stored("0", signHead("0"))],
      anchors: [archive("older.remitbak", "0"), archive("newer.remitbak", "1")]
    })

    expect(result.findings).toEqual([
      expect.objectContaining({ code: "database_rolled_back", anchor: "newer.remitbak", line: 1 })
    ])
    expect(result.latestAnchored).toEqual({ sealNo: "0", chainHash: "01".repeat(32) })
  })

  test("it should report an archive that carries no checkpoint as unanchored", () => {
    const base = evidence()
    const result = checkCheckpoints({
      ...base,
      anchors: [...base.anchors, { kind: "unanchored_archive", name: "backup.remitbak" }]
    })

    expect(result.findings).toEqual([
      expect.objectContaining({
        code: "anchor_unanchored",
        severity: "unverifiable",
        anchor: "backup.remitbak"
      })
    ])
  })

  test("it should split complete lines from a torn tail", () => {
    expect(splitAnchorText("")).toEqual({ lines: [], torn: false })
    expect(splitAnchorText("a\nb\n")).toEqual({ lines: ["a", "b"], torn: false })
    expect(splitAnchorText("a\nb")).toEqual({ lines: ["a"], torn: true })
  })
})

function makeSigner(): CheckpointSigner {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const { x } = publicKey.export({ format: "jwk" })

  return {
    publicKey: Buffer.from(x ?? "", "base64url"),
    sign: (message) => sign(null, message, privateKey)
  }
}
