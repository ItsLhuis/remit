import { createBullmqArm } from "./bullmqArm"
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

  return requested.map((name) => {
    const arm = ARM_NAMES.find((candidate) => candidate === name)

    if (!arm) throw new Error(`QUEUE_SPIKE_ARMS names an unknown arm "${name}"`)

    return arm
  })
}

export function createArm(name: ArmName): QueueArm {
  switch (name) {
    case "A":
    case "B":
      return createBullmqArm(name)
    case "C":
      return createPgBossArm()
  }
}
