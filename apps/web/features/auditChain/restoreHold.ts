import { setTimeout as sleep } from "node:timers/promises"

import { client } from "@/database"

import { AUDIT_SEALER_LOCK_ID } from "./chainTransaction"
import {
  type AdoptionActor,
  CHAIN_LOCK_ATTEMPTS,
  CHAIN_LOCK_RETRY_MS,
  type RestoredAuditEpoch,
  sealRestoredEpoch
} from "./systemWrites"

// A restore's hold on the chain: the sealer's lock, taken as a session lock on a connection of its
// own, until `release`.
export type AuditChainHold = {
  sealRestoredEpoch: (actor: AdoptionActor, operationId: string) => Promise<RestoredAuditEpoch>
  release: () => Promise<void>
}

type ReservedConnection = Awaited<ReturnType<typeof client.reserve>>

// Takes the sealer's lock for `remit:restore` (design "Restore ordering") as a session lock on a
// connection reserved for it, so it lasts across `pg_restore`, the migrations, the verification and
// the restored epoch's seal. Until `release`, every sealing pass and checkpoint finds the chain
// busy: none can seal a half-restored table or sign its head. A pass holding the lock is waited
// out; null means the chain stayed busy. If the process dies, Postgres ends the session and
// releases the lock with it.
export async function holdAuditChain(): Promise<AuditChainHold | null> {
  const connection = await client.reserve()

  try {
    for (let attempt = 1; attempt <= CHAIN_LOCK_ATTEMPTS; attempt += 1) {
      const [lock] = await connection<{ acquired: boolean }[]>`
        SELECT pg_try_advisory_lock(${AUDIT_SEALER_LOCK_ID}::bigint) AS acquired
      `

      if (lock?.acquired) {
        return {
          sealRestoredEpoch,
          release: () => releaseAuditChain(connection)
        }
      }

      if (attempt < CHAIN_LOCK_ATTEMPTS) await sleep(CHAIN_LOCK_RETRY_MS)
    }
  } catch (error) {
    connection.release()

    throw error
  }

  connection.release()

  return null
}

async function releaseAuditChain(connection: ReservedConnection): Promise<void> {
  try {
    await connection`SELECT pg_advisory_unlock(${AUDIT_SEALER_LOCK_ID}::bigint)`
  } finally {
    connection.release()
  }
}
