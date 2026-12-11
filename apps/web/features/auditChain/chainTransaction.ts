import { sql } from "drizzle-orm"

import { type database } from "@/database"

// What the sealing pass (`systemWrites.ts`) and the checkpoint writes (`checkpointWrites.ts`) share.

// The sealer's advisory lock, a key space of its own beside `BACKUP_LOCK_ID` and
// `ROTATION_LOCK_ID`, so one writer at a time builds on the chain or signs its head. A sealing pass
// and a checkpoint take it for their transaction and return when another holder has it.
export const AUDIT_SEALER_LOCK_ID = "3870418265112094557"

export type SealTransaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

// Integer microseconds read from SQL, and the column written from exactly that integer
// (`timestampFromMicros`), so the time a hash or a signature covers is the time stored to the
// microsecond.
export async function readClockMicros(transaction: SealTransaction): Promise<string> {
  const [clock] = await transaction.execute<{ micros: string }>(sql`
    SELECT (extract(epoch FROM clock_timestamp()) * 1000000)::bigint::text AS micros
  `)

  if (!clock) throw new Error("The database returned no clock reading")

  return clock.micros
}

// Through the interval's text form: multiplying an interval by the count goes through a float and
// loses microseconds on large values, the text form does not.
export function timestampFromMicros(micros: string) {
  return sql`timestamptz 'epoch' + (${micros}::text || ' microseconds')::interval`
}
