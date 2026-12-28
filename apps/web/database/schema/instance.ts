import { boolean, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core"

import { timestamps } from "./helpers"

// The instance claim: a single row whose existence marks the instance as owned. The registration
// hook inserts it for a no-invitation sign-up, and the unique index below refuses a second insert,
// so two simultaneous first registrations are settled by the database rather than by the hook's
// read. `singleton` is always `true`; its sole purpose is to carry the one-row unique index.
export const instance = pgTable(
  "instance",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    singleton: boolean("singleton").notNull().default(true),
    ...timestamps
  },
  (table) => [uniqueIndex("uq_instance_singleton").on(table.singleton)]
)
