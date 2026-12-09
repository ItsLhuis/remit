import { describe, expect, test } from "vitest"

import { computeRowsDigest, hashAuditRow } from "../chain"
import { type AuditRowInput } from "../encoding"
import { advanceWatermark, chooseWatermarkBound, hashSealBatch, isHorizonBehindSeal } from "../seal"

function makeRow(seq: string, metadataJson: string | null = '{"count":1}'): AuditRowInput {
  return {
    seq,
    txId: "900",
    createdAtMicros: "1765280000000000",
    event: "client.created",
    actorType: "system",
    actorId: "probe",
    onBehalfOfType: null,
    onBehalfOfId: null,
    sessionId: null,
    authMethod: "none",
    actorRoles: null,
    entityId: null,
    correlationId: null,
    targetEntityType: "client",
    targetEntityId: "client_1",
    metadataJson,
    ipAddress: null,
    userAgent: null
  }
}

describe("chooseWatermarkBound", () => {
  test("takes the largest candidate whose transaction id the horizon has reached", () => {
    const bound = chooseWatermarkBound({
      watermark: "10",
      horizon: "500",
      candidates: [
        { seq: "40", xid: "500" },
        { seq: "90", xid: "501" },
        { seq: "25", xid: "120" }
      ]
    })

    expect(bound).toBe("40")
  })

  test("keeps the stored watermark when no candidate has been reached", () => {
    const bound = chooseWatermarkBound({
      watermark: "10",
      horizon: "499",
      candidates: [{ seq: "40", xid: "500" }]
    })

    expect(bound).toBe("10")
  })

  test("never moves below the stored watermark when a reached candidate is lower", () => {
    const bound = chooseWatermarkBound({
      watermark: "10",
      horizon: "800",
      candidates: [{ seq: "7", xid: "500" }]
    })

    expect(bound).toBe("10")
  })

  test("compares transaction ids past a safe integer exactly", () => {
    const bound = chooseWatermarkBound({
      watermark: "0",
      horizon: "9007199254740993",
      candidates: [{ seq: "5", xid: "9007199254740994" }]
    })

    expect(bound).toBe("0")
  })
})

describe("advanceWatermark", () => {
  test("moves up to the bound when nothing at or below it waits", () => {
    expect(advanceWatermark({ watermark: "10", bound: "40", smallestUnsealedSeq: null })).toBe("40")
  })

  test("stops short of the first row at or below the bound still unsealed", () => {
    expect(advanceWatermark({ watermark: "10", bound: "40", smallestUnsealedSeq: "23" })).toBe("22")
  })

  test("stays put when the row just above it is unsealed", () => {
    expect(advanceWatermark({ watermark: "10", bound: "40", smallestUnsealedSeq: "11" })).toBe("10")
  })
})

test("treats a horizon below the last seal's as behind, and an equal one as not", () => {
  expect([
    isHorizonBehindSeal("499", "500"),
    isHorizonBehindSeal("500", "500"),
    isHorizonBehindSeal("9007199254740994", "9007199254740993")
  ]).toEqual([true, false, false])
})

describe("hashSealBatch", () => {
  test("hashes every row in order and digests the hashes", () => {
    const rows = [makeRow("3"), makeRow("4"), makeRow("9")]

    const batch = hashSealBatch(rows)

    const expectedHashes = rows.map((row) => hashAuditRow(row, 1))

    expect(batch.rows).toEqual(
      rows.map((row, index) => ({
        seq: row.seq,
        encodingVersion: 1,
        rowHash: expectedHashes[index]
      }))
    )
    expect(batch.rowsDigest).toEqual(computeRowsDigest(expectedHashes))
    expect(batch.unencodable).toBeNull()
  })

  test("stops at the first row the encoding refuses and names it without its value", () => {
    const rows = [makeRow("3"), makeRow("4", '{"total":1.0}'), makeRow("5")]

    const batch = hashSealBatch(rows)

    expect(batch.rows.map((row) => row.seq)).toEqual(["3"])
    expect(batch.rowsDigest).toEqual(computeRowsDigest([hashAuditRow(rows[0] ?? makeRow("0"), 1)]))
    expect(batch.unencodable?.seq).toBe("4")
    expect(batch.unencodable?.problem).toContain('["total"]')
    expect(batch.unencodable?.problem).not.toContain("1.0")
  })

  test("rethrows a failure that is not the encoding refusing a value", () => {
    const row = { ...makeRow("3"), actorRoles: 7 } as unknown as AuditRowInput

    expect(() => hashSealBatch([row])).toThrow(TypeError)
  })
})
