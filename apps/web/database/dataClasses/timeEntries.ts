import { type timeEntries } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const timeEntriesDataClasses = {
  time_entries: {
    class: "workRecord",
    subject: { kind: "party", path: ["projectId", "clientId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      projectId: { sensitivity: "normal", freeText: false },
      taskId: { sensitivity: "normal", freeText: false },
      userId: {
        subject: { kind: "principal", path: ["userId"] },
        sensitivity: "normal",
        freeText: false
      },
      startedAt: { sensitivity: "normal", freeText: false },
      endedAt: { sensitivity: "normal", freeText: false },
      durationSeconds: { sensitivity: "normal", freeText: false },
      billable: { sensitivity: "normal", freeText: false },
      hourlyRateOverrideCents: { sensitivity: "normal", freeText: false },
      hourlyRateSnapshotCents: { sensitivity: "normal", freeText: false },
      description: { sensitivity: "normal", freeText: true },
      source: { sensitivity: "normal", freeText: false },
      invoicedInId: { sensitivity: "normal", freeText: false },
      deletedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof timeEntries>>
}
