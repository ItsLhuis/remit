import { type SQLWrapper } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/postgres-js"

import postgres from "postgres"

import { env } from "@/lib/config/env"

import * as schema from "./schema"

export const client = postgres(env.DATABASE_URL)
export const database = drizzle(client, { schema })

const dialect = new PgDialect()

type StatementParameter = string | number | bigint | boolean | null

// Runs Drizzle `sql` statements on one reserved connection (`client.reserve()`), for work that must
// share a session with an advisory lock taken on it. Drizzle cannot run there itself: it binds to a
// pool, and postgres.js starts every `begin` on a pooled connection of its own choosing. Rows come
// back as `database.execute` returns them.
export function onReservedConnection(connection: postgres.ReservedSql) {
  return {
    execute: <Row extends Record<string, unknown>>(statement: SQLWrapper) => {
      const query = dialect.sqlToQuery(statement.getSQL())

      return connection.unsafe<Row[]>(query.sql, query.params.map(toStatementParameter))
    }
  }
}

// The values a `sql` template binds are the ones its caller wrote. Anything else would reach
// postgres.js without the serializers Drizzle applies on its own path, so it is refused.
function toStatementParameter(value: unknown): StatementParameter {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  ) {
    return value
  }

  throw new TypeError("A statement on a reserved connection binds only scalar values")
}
