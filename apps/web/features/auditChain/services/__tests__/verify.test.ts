import { describe, expect, test } from "vitest"

import { computeChainHash, computeGenesisHash, computeRowsDigest, hashAuditRow } from "../chain"
import { type AuditRowInput } from "../encoding"
import {
  buildCompletenessBounds,
  checkOrphanedRecords,
  checkSealLinks,
  checkSealRows,
  checkUnsealedRows,
  computeInstance,
  createFinding,
  decideVerifyOutcome,
  findUnencodableRows,
  groupSealsForReading,
  indexSealHeads,
  type SealedRowEvidence,
  type SealEvidence,
  verifyExitCode
} from "../verify"

const NONCE = "11".repeat(32)

const NO_BOUND = { previous: null, caughtUpHorizon: null }

type SealSpec = {
  rows: AuditRowInput[]
  horizon: string
  caughtUp?: boolean
  epoch?: string
}

function makeRow(seq: string, txId = "100", metadataJson = '{"enabled":true}'): AuditRowInput {
  return {
    seq,
    txId,
    createdAtMicros: "1765280000000000",
    event: "settings.mcp.updated",
    actorType: "system",
    actorId: "probe",
    onBehalfOfType: null,
    onBehalfOfId: null,
    sessionId: null,
    authMethod: "none",
    actorRoles: null,
    entityId: null,
    correlationId: null,
    targetEntityType: "instance",
    targetEntityId: null,
    metadataJson,
    ipAddress: null,
    userAgent: null
  }
}

function recordsOf(rows: readonly AuditRowInput[]): SealedRowEvidence[] {
  return rows.map((row) => ({
    seq: row.seq,
    encodingVersion: 1,
    rowHash: hashAuditRow(row, 1).toString("hex"),
    row
  }))
}

// Seals hashed as the sealer hashes them, numbered from 0, each linked to the one before.
function buildChain(specs: readonly SealSpec[]): SealEvidence[] {
  let previous = computeGenesisHash(Buffer.from(NONCE, "hex"))

  return specs.map((spec, index) => {
    const records = recordsOf(spec.rows)
    const rowsDigest = computeRowsDigest(
      records.map((record) => Buffer.from(record.rowHash, "hex"))
    )
    const header = {
      sealNo: String(index),
      epoch: spec.epoch ?? "0",
      horizon: spec.horizon,
      firstSeq: spec.rows[0]?.seq ?? null,
      lastSeq: spec.rows.at(-1)?.seq ?? null,
      rowCount: String(spec.rows.length),
      rowsDigest,
      sealedAtMicros: String(1765280000000000 + index)
    }

    previous = computeChainHash(previous, header)

    return {
      ...header,
      rowsDigest: rowsDigest.toString("hex"),
      chainHash: previous.toString("hex"),
      genesisNonce: index === 0 ? NONCE : null,
      caughtUp: spec.caughtUp ?? true
    }
  })
}

describe("seal links", () => {
  const chain = buildChain([
    { rows: [makeRow("1")], horizon: "200" },
    { rows: [makeRow("2")], horizon: "300" },
    { rows: [makeRow("3")], horizon: "400" }
  ])

  test("it should find nothing wrong with a chain whose every link recomputes", () => {
    expect(checkSealLinks(chain, null)).toEqual([])
  })

  test("it should report a missing seal by its number and how many are missing", () => {
    const [first, , third] = chain

    expect(checkSealLinks(first && third ? [first, third] : [], null)).toEqual([
      expect.objectContaining({ code: "seal_missing", sealNo: "1", count: 1 })
    ])
  })

  test("it should report the rewritten seal and the seal whose link it breaks", () => {
    const rewritten = chain.map((seal) =>
      seal.sealNo === "1" ? { ...seal, chainHash: "ab".repeat(32) } : seal
    )

    expect(checkSealLinks(rewritten, null).map((finding) => finding.sealNo)).toEqual(["1", "2"])
  })

  test("it should report a seal 0 that records no nonce, and an epoch that goes back", () => {
    const [first, second, third] = chain
    const broken =
      first && second && third
        ? [{ ...first, genesisNonce: null }, { ...second, epoch: "1" }, third]
        : []

    expect(checkSealLinks(broken, null).map((finding) => finding.code)).toEqual([
      "seal_chain_mismatch",
      "seal_chain_mismatch",
      "seal_epoch_regressed"
    ])
  })

  test("it should check only the seals after a trusted start", () => {
    const rewritten = chain.map((seal) =>
      seal.sealNo === "0" ? { ...seal, genesisNonce: null } : seal
    )

    expect(checkSealLinks(rewritten, { sealNo: "0", chainHash: "" })).toEqual([])
  })
})

describe("seal rows", () => {
  const rows = [makeRow("1"), makeRow("2"), makeRow("3")]
  const [seal] = buildChain([{ rows, horizon: "200" }])

  function check(records: SealedRowEvidence[]) {
    return seal ? checkSealRows(seal, records, NO_BOUND) : []
  }

  test("it should find nothing wrong with records that match their rows and their seal", () => {
    expect(check(recordsOf(rows))).toEqual([])
  })

  test("it should report an edited row, a deleted row and an unknown encoding by seq", () => {
    const records = recordsOf(rows).map((record) => {
      if (record.seq === "1") return { ...record, row: makeRow("1", "100", '{"enabled":false}') }
      if (record.seq === "2") return { ...record, row: null }

      return { ...record, encodingVersion: 9 }
    })

    expect(check(records).map(({ code, seq }) => ({ code, seq }))).toEqual([
      { code: "row_edited", seq: "1" },
      { code: "row_deleted", seq: "2" },
      { code: "encoding_version_unknown", seq: "3" }
    ])
  })

  test("it should report a row that no longer encodes as edited", () => {
    const records = recordsOf(rows).map((record) =>
      record.seq === "2" ? { ...record, row: makeRow("2", "100", '{"count":1.0}') } : record
    )

    expect(check(records)).toEqual([expect.objectContaining({ code: "row_edited", seq: "2" })])
  })

  test("it should report a seal whose records were removed", () => {
    expect(check(recordsOf(rows).slice(0, 2))).toEqual([
      expect.objectContaining({ code: "seal_rows_mismatch", sealNo: "0" })
    ])
  })
})

describe("completeness", () => {
  function lateSeqs(specs: SealSpec[]): (string | null)[] {
    const chain = buildChain(specs)
    const bounds = buildCompletenessBounds(chain)

    return chain.flatMap((seal, index) =>
      checkSealRows(seal, recordsOf(specs[index]?.rows ?? []), bounds.get(seal.sealNo) ?? NO_BOUND)
        .filter((finding) => finding.code === "row_late")
        .map((finding) => finding.seq)
    )
  }

  test("it should accept rows below the horizon in the later seals of the same pass", () => {
    expect(
      lateSeqs([
        { rows: [makeRow("1", "100")], horizon: "200", caughtUp: false },
        { rows: [makeRow("2", "150")], horizon: "200" }
      ])
    ).toEqual([])
  })

  test("it should report a row below the horizon of a pass that had caught up", () => {
    expect(
      lateSeqs([
        { rows: [makeRow("1", "100")], horizon: "200" },
        { rows: [makeRow("2", "150")], horizon: "300" },
        { rows: [makeRow("3", "350")], horizon: "400" }
      ])
    ).toEqual(["2"])
  })

  test("it should report a row below the previous seal's horizon and its last seq", () => {
    expect(
      lateSeqs([
        { rows: [makeRow("10", "100"), makeRow("11", "100")], horizon: "200", caughtUp: false },
        { rows: [makeRow("5", "150"), makeRow("12", "150")], horizon: "300" }
      ])
    ).toEqual(["5"])
  })

  test("it should take whether a pass caught up from its seal, never from how many rows it holds", () => {
    expect(
      lateSeqs([
        { rows: [makeRow("1", "100")], horizon: "200", caughtUp: false },
        { rows: [makeRow("2", "150")], horizon: "300" }
      ])
    ).toEqual([])
  })

  test("it should know nothing of the seals before a new epoch", () => {
    expect(
      lateSeqs([
        { rows: [makeRow("1", "100")], horizon: "200" },
        { rows: [makeRow("2", "50")], horizon: "60", epoch: "1" }
      ])
    ).toEqual([])
  })
})

describe("reading and indexing seals", () => {
  const chain = buildChain([
    { rows: [makeRow("1"), makeRow("2")], horizon: "200" },
    { rows: [makeRow("3")], horizon: "300" },
    { rows: [makeRow("4")], horizon: "400" }
  ])

  test("it should group seals up to the read batch and skip those up to the start", () => {
    const oversized = chain.map((seal) =>
      seal.sealNo === "0" ? { ...seal, rowCount: "6000" } : seal
    )

    expect(
      groupSealsForReading(oversized, null).map((group) => group.map((seal) => seal.sealNo))
    ).toEqual([["0"], ["1", "2"]])
    expect(
      groupSealsForReading(chain, { sealNo: "1", chainHash: "" }).map((group) =>
        group.map((seal) => seal.sealNo)
      )
    ).toEqual([["2"]])
  })

  test("it should count every row sealed up to each seal, and name the chain by seal 0", () => {
    expect([...indexSealHeads(chain).values()].map((head) => head.cumulativeRowCount)).toEqual([
      "2",
      "3",
      "4"
    ])
    expect(computeInstance(chain)).toBe(
      computeGenesisHash(Buffer.from(NONCE, "hex")).toString("hex")
    )
    expect(computeInstance(chain.slice(1))).toBeNull()
  })

  test("it should report records left behind by a deleted seal", () => {
    expect(checkOrphanedRecords([{ sealNo: "4", count: 3 }])).toEqual([
      expect.objectContaining({ code: "sealed_rows_orphaned", sealNo: "4", count: 3 })
    ])
  })
})

describe("unsealed rows", () => {
  const minutes = (count: number) => String(count * 60 * 1_000_000)

  test("it should report rows below the watermark and rows the encoding refuses", () => {
    expect(
      checkUnsealedRows({
        belowWatermark: ["4"],
        count: 2,
        oldest: { seq: "4", createdAtMicros: "0" },
        unencodable: ["9"],
        nowMicros: minutes(1)
      }).map(({ code, seq }) => ({ code, seq }))
    ).toEqual([
      { code: "row_unsealed_below_watermark", seq: "4" },
      { code: "row_unencodable", seq: "9" }
    ])
  })

  test("it should warn of a stalled sealer once the oldest row has waited five minutes", () => {
    const evidence = {
      belowWatermark: [],
      count: 3,
      oldest: { seq: "7", createdAtMicros: "0" },
      unencodable: []
    }

    expect(checkUnsealedRows({ ...evidence, nowMicros: String(Number(minutes(5)) - 1) })).toEqual(
      []
    )
    expect(checkUnsealedRows({ ...evidence, nowMicros: minutes(5) })).toEqual([
      expect.objectContaining({ code: "sealer_stalled", severity: "warning", seq: "7", count: 3 })
    ])
  })

  test("it should find the rows the current encoding refuses", () => {
    expect(findUnencodableRows([makeRow("1"), makeRow("2", "100", '{"count":1.0}')])).toEqual(["2"])
  })
})

describe("outcome", () => {
  test("it should let tampering decide, then anything unchecked, and never a warning", () => {
    const tampering = createFinding("row_edited")
    const unverifiable = createFinding("anchor_log_torn")
    const warning = createFinding("sealer_stalled")
    const outcomes = [
      [tampering, unverifiable, warning],
      [unverifiable, warning],
      [warning],
      []
    ].map(decideVerifyOutcome)

    expect(outcomes).toEqual(["tampering", "unverifiable", "verified", "verified"])
    expect(outcomes.map(verifyExitCode)).toEqual([1, 2, 0, 0])
  })
})
