import { type reportExports } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const reportExportsDataClasses = {
  report_exports: {
    class: "operationalLog",
    subject: { kind: "principal", path: ["requestedByUserId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      report: { sensitivity: "normal", freeText: false },
      filters: { subject: { kind: "indirect" }, sensitivity: "normal", freeText: false },
      status: { sensitivity: "normal", freeText: false },
      failureReason: { sensitivity: "normal", freeText: true },
      requestedByUserId: { sensitivity: "normal", freeText: false },
      storageKey: { sensitivity: "normal", freeText: false, storage: "file" },
      startedAt: { sensitivity: "normal", freeText: false },
      completedAt: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof reportExports>>
}
