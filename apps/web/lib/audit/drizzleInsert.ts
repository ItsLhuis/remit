import { type auditLogs } from "@/database/schema"

import { type AuditRow } from "./row"

type Database = typeof import("@/database").database

// Narrowed to the one method used, so a transaction satisfies it as well as the database.
export type AuditInsertExecutor = Pick<Database, "insert">

// The insert for a command that loads `@/database` only once its environment is loaded
// (`scripts/core/cli/bootstrap.ts`): `writeAuditEntry` imports `@/database`, and
// `@/database/schema` reaches `@/lib/config/env`, both of which validate the environment as they
// load. So the executor and the `audit_logs` table arrive as arguments, and this file imports them
// as types only, like `row.ts`. It inserts the row `buildAuditRow` built, the same row
// `writeAuditEntry` inserts.
export async function insertAuditRowWithDrizzle(
  executor: AuditInsertExecutor,
  table: typeof auditLogs,
  row: AuditRow
): Promise<void> {
  await executor.insert(table).values(row)
}
