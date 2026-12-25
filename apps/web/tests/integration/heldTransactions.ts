import { sql } from "drizzle-orm"

import { database } from "./database"

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0]

type HeldTransaction = { commit: () => Promise<void> }

// Runs `work` on a connection of its own and leaves its transaction open, with every lock it took,
// until `commit`. Commit in a `finally`: a transaction left open blocks the truncation before the
// next test.
export async function holdTransaction(
  work: (transaction: Transaction) => Promise<unknown>
): Promise<HeldTransaction> {
  const worked = Promise.withResolvers<void>()
  const committed = Promise.withResolvers<void>()

  const transaction = database.transaction(async (held) => {
    await work(held)

    worked.resolve()

    await committed.promise
  })

  await Promise.race([worked.promise, transaction])

  return {
    commit: () => {
      committed.resolve()

      return transaction
    }
  }
}

// Proves that this many connections wait on a lock, instead of sleeping and hoping that they do.
export async function waitForBlockedConnections(count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await database.execute<{ blocked: number }>(
      sql`select count(*)::int as blocked from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
    )

    if (Number(rows[0]?.blocked ?? 0) >= count) return

    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  throw new Error(`Fewer than ${count} connections ever waited on a lock`)
}
