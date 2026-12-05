import { type BullmqArmOptions, createBullmqArm } from "./bullmqArm"
import { createPgBossArm } from "./pgBossArm"
import { type ArmName, type QueueArm } from "./queueArm"

const ARM_NAMES: readonly ArmName[] = ["A", "B", "C"]

// `QUEUE_SPIKE_ARMS=C` runs one arm while working on it; an unknown name fails loudly rather than
// silently running nothing.
export function selectArms(): ArmName[] {
  const requested = (process.env.QUEUE_SPIKE_ARMS ?? ARM_NAMES.join(","))
    .split(",")
    .map((name) => name.trim().toUpperCase())
    .filter((name) => name.length > 0)

  return requested.map(toArmName)
}

export function toArmName(name: string): ArmName {
  const arm = ARM_NAMES.find((candidate) => candidate === name)

  if (!arm) throw new Error(`Unknown arm "${name}"`)

  return arm
}

// The relay and queue-clearing options are BullMQ's alone: a pg-boss instance has no relay and
// clears nothing, so arm C takes only the lease.
export function createArm(name: ArmName, options: BullmqArmOptions = {}): QueueArm {
  switch (name) {
    case "A":
    case "B":
      return createBullmqArm(name, options)
    case "C":
      return createPgBossArm({ lease: options.lease })
  }
}
