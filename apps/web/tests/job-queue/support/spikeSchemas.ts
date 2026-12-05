import { sql } from "drizzle-orm"
import { integer, jsonb, pgSchema, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core"

import { database } from "@/tests/integration/database"

export const QUEUE_SPIKE_SCHEMA = "queue_spike"
export const QUEUE_SPIKE_PGBOSS_SCHEMA = "queue_spike_pgboss"
export const QUEUE_SPIKE_BULLMQ_SCHEMA = "queue_spike_bullmq"

const SPIKE_SCHEMAS = [QUEUE_SPIKE_SCHEMA, QUEUE_SPIKE_PGBOSS_SCHEMA, QUEUE_SPIKE_BULLMQ_SCHEMA]

const spikeSchema = pgSchema(QUEUE_SPIKE_SCHEMA)

export type JobData = Record<string, unknown>

export const businessRows = spikeSchema.table("business_row", {
  id: uuid("id")
    .primaryKey()
    .default(sql`uuidv7()`),
  label: text("label").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
})

// `id` is a UUIDv7, so ordering by it claims the oldest rows first, and it doubles as the job id
// the relay enqueues with unless `job_id` carries one derived from a deterministic key: BullMQ
// refuses a custom id that has a colon or is all digits, and pg-boss takes only a UUID, so one value
// suits every arm. Two rows sharing a `job_id` are both published and collapse in the queue.
// `claimed_until` is the relay's lease: a claimer that dies between claiming a row and marking it
// published leaves a row another pass reclaims once the lease runs out. `group_id` is the group the
// job belongs to, carried so a relay could hand it to a back end that caps a group's concurrency.
// `job_name`, `attempts` and `backoff_ms` are what the job is enqueued with when they differ from the
// queue's: a job name other than the queue's, and a per-job retry override.
export const outbox = spikeSchema.table("outbox", {
  id: uuid("id")
    .primaryKey()
    .default(sql`uuidv7()`),
  arm: text("arm").notNull(),
  queue: text("queue").notNull(),
  jobId: uuid("job_id"),
  groupId: text("group_id"),
  jobName: text("job_name"),
  attempts: integer("attempts"),
  backoffMs: integer("backoff_ms"),
  data: jsonb("data").$type<JobData>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  claimedUntil: timestamp("claimed_until", { withTimezone: true }),
  publishedAt: timestamp("published_at", { withTimezone: true })
})

// The scheduled-job stats `lib/jobs/stats.ts` keeps in a Redis hash, kept in Postgres for the arms
// that run without Redis: written by the worker, read by a process that runs none.
export const scheduledJobStats = spikeSchema.table(
  "scheduled_job_stats",
  {
    arm: text("arm").notNull(),
    job: text("job").notNull(),
    completed: integer("completed").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true })
  },
  (table) => [primaryKey({ columns: [table.arm, table.job] })]
)

// The rate-limit counters `lib/rateLimit/redisAdapter.ts` keeps in Redis, kept in Postgres for the
// instance without Redis: one row per key, holding its current window's count and when it closes.
export const rateLimitWindows = spikeSchema.table("rate_limit_window", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull()
})

// Hand-written DDL rather than drizzle-kit's generator: `drizzle-kit/api` assigns an enumerable
// `Array.prototype.random` on import (see `tests/better-auth/support/spikeSchema.ts`), and the queue
// libraries under test must run on an unpatched runtime. The statements mirror the tables above.
const CREATE_SPIKE_TABLES = [
  `CREATE TABLE "${QUEUE_SPIKE_SCHEMA}"."business_row" (
    "id" uuid PRIMARY KEY DEFAULT uuidv7(),
    "label" text NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE "${QUEUE_SPIKE_SCHEMA}"."outbox" (
    "id" uuid PRIMARY KEY DEFAULT uuidv7(),
    "arm" text NOT NULL,
    "queue" text NOT NULL,
    "job_id" uuid,
    "group_id" text,
    "job_name" text,
    "attempts" integer,
    "backoff_ms" integer,
    "data" jsonb NOT NULL,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "claimed_until" timestamptz,
    "published_at" timestamptz
  )`,
  `CREATE INDEX "outbox_unpublished_idx" ON "${QUEUE_SPIKE_SCHEMA}"."outbox" ("arm", "id")
    WHERE "published_at" IS NULL`,
  `CREATE TABLE "${QUEUE_SPIKE_SCHEMA}"."scheduled_job_stats" (
    "arm" text NOT NULL,
    "job" text NOT NULL,
    "completed" integer NOT NULL DEFAULT 0,
    "failed" integer NOT NULL DEFAULT 0,
    "last_success_at" timestamptz,
    PRIMARY KEY ("arm", "job")
  )`,
  `CREATE TABLE "${QUEUE_SPIKE_SCHEMA}"."rate_limit_window" (
    "key" text PRIMARY KEY,
    "count" integer NOT NULL,
    "reset_at" timestamptz NOT NULL
  )`
]

// Drops whatever an interrupted run left behind before creating, so one aborted file cannot fail
// every run after it.
export async function createSpikeSchemas(): Promise<void> {
  await dropSpikeSchemas()

  for (const schema of SPIKE_SCHEMAS) {
    await database.execute(sql.raw(`CREATE SCHEMA "${schema}"`))
  }

  for (const statement of CREATE_SPIKE_TABLES) {
    await database.execute(sql.raw(statement))
  }
}

export async function dropSpikeSchemas(): Promise<void> {
  for (const schema of SPIKE_SCHEMAS) {
    await database.execute(sql.raw(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`))
  }
}

export async function listSpikeSchemas(): Promise<string[]> {
  const rows = await database.execute<{ schema_name: string }>(sql`
    SELECT schema_name FROM information_schema.schemata
    WHERE schema_name LIKE 'queue\_spike%'
    ORDER BY schema_name
  `)

  return rows.map((row) => row.schema_name)
}

// Compared before and after a file rather than matched against known names, so a table pg-boss or
// BullMQ creates in `public` after ignoring its schema option is caught whatever it is called.
export async function listPublicTables(): Promise<string[]> {
  const rows = await database.execute<{ table_name: string }>(sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public'
    ORDER BY table_name
  `)

  return rows.map((row) => row.table_name)
}
