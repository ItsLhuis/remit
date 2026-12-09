export { computeChainHash, computeGenesisHash } from "./chain"

export { type AuditRowInput } from "./encoding"

export {
  advanceWatermark,
  chooseWatermarkBound,
  hashSealBatch,
  isHorizonBehindSeal,
  type WatermarkCandidate
} from "./seal"
