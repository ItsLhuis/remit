import { type dataExports } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const dataExportsDataClasses = {
  data_exports: {
    class: "operationalLog",
    subject: { kind: "principal", path: ["requestedByUserId"] },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      scope: { sensitivity: "normal", freeText: false },
      clientId: {
        subject: { kind: "party", path: ["clientId"] },
        sensitivity: "normal",
        freeText: false
      },
      status: { sensitivity: "normal", freeText: false },
      progress: { sensitivity: "normal", freeText: false },
      startedAt: { sensitivity: "normal", freeText: false },
      completedAt: { sensitivity: "normal", freeText: false },
      failureReason: { sensitivity: "normal", freeText: true },
      requestedByUserId: { sensitivity: "normal", freeText: false },
      // Personal: a client export's file name carries the client's name, and its storage key ends
      // in that file name.
      filename: { sensitivity: "personal", freeText: false },
      storageKey: { sensitivity: "personal", freeText: false, storage: "file" },
      sizeBytes: { sensitivity: "normal", freeText: false },
      entryCount: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false },
      updatedAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof dataExports>>
}
