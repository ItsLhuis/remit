import { customType } from "drizzle-orm/pg-core"

// Drizzle has no `xid8` builder. postgres.js has no parser for its OID either and returns the
// decimal text, which is the form a transaction id keeps: it can exceed a safe integer.
export const transactionId = customType<{ data: string; driverData: string }>({
  dataType() {
    return "xid8"
  }
})
