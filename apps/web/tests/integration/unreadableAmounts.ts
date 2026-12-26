import { sql } from "drizzle-orm"
import { type PgColumn } from "drizzle-orm/pg-core"

import { database } from "./database"

// Stores the smallest amount past the safe integer range. It takes raw SQL, because `amountColumn`
// refuses to write it.
export async function storeUnreadableAmount(column: PgColumn, id: string): Promise<void> {
  await database.execute(
    sql`update ${column.table} set ${sql.identifier(column.name)} = 9007199254740992 where id = ${id}`
  )
}
