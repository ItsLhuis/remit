import { createHash } from "node:crypto"

import {
  type AuditRowEncodingVersion,
  type AuditRowInput,
  encodeAuditRow,
  encodeBytes,
  encodeInteger,
  encodeText
} from "./encoding"

const SEAL_DOMAIN_TAG = "remit-audit-seal"

const GENESIS_DOMAIN_TAG = "remit-audit-genesis"

const CHAIN_FORMAT_VERSION = "1"

const HASH_INPUT_BYTES = 32

// What `chain_hash` covers of a seal. The sealer's contiguous watermark, and the candidate it moves
// by, are not here: they only let a pass skip rows it already sealed, and verification decides what
// is sealed from the per-row seal records, never from them. Nor is `caught_up`, which only narrows
// which late rows verification can name (`audit-trail` spec, D4). Integers are decimal strings, as in
// `encoding.ts`, and `sealedAtMicros` is integer microseconds since the epoch, UTC. An empty seal
// has no first or last `seq`.
export type AuditSealHeader = {
  sealNo: string
  epoch: string
  horizon: string
  firstSeq: string | null
  lastSeq: string | null
  rowCount: string
  rowsDigest: Uint8Array
  sealedAtMicros: string
}

export function hashAuditRow(row: AuditRowInput, version: AuditRowEncodingVersion): Buffer {
  return sha256(encodeAuditRow(row, version))
}

// Every row hash is exactly 32 bytes, so their plain concatenation is unambiguous. The caller
// passes them in `seq` order, the order a seal holds its rows in.
export function computeRowsDigest(rowHashesInSeqOrder: readonly Uint8Array[]): Buffer {
  rowHashesInSeqOrder.forEach((rowHash) => assertThirtyTwoBytes(rowHash, "A row hash"))

  return sha256(Buffer.concat(rowHashesInSeqOrder))
}

export function computeChainHash(previousChainHash: Uint8Array, header: AuditSealHeader): Buffer {
  assertThirtyTwoBytes(previousChainHash, "The previous chain hash")
  assertThirtyTwoBytes(header.rowsDigest, "The rows digest")

  return sha256(
    Buffer.concat([
      encodeText(SEAL_DOMAIN_TAG),
      encodeInteger(CHAIN_FORMAT_VERSION),
      encodeBytes(previousChainHash),
      encodeInteger(header.sealNo),
      encodeInteger(header.epoch),
      encodeInteger(header.horizon),
      encodeInteger(header.firstSeq),
      encodeInteger(header.lastSeq),
      encodeInteger(header.rowCount),
      encodeBytes(header.rowsDigest),
      encodeInteger(header.sealedAtMicros)
    ])
  )
}

// The chain's identity, and the previous chain hash of seal 0, which records the nonce. Remit has
// no instance identifier, so a fresh install draws a new nonce and a restore keeps the old one.
export function computeGenesisHash(nonce: Uint8Array): Buffer {
  assertThirtyTwoBytes(nonce, "The genesis nonce")

  return sha256(
    Buffer.concat([
      encodeText(GENESIS_DOMAIN_TAG),
      encodeInteger(CHAIN_FORMAT_VERSION),
      encodeBytes(nonce)
    ])
  )
}

function sha256(bytes: Uint8Array): Buffer {
  return createHash("sha256").update(bytes).digest()
}

function assertThirtyTwoBytes(value: Uint8Array, name: string): void {
  if (value.length !== HASH_INPUT_BYTES) throw new RangeError(`${name} must be 32 bytes`)
}
