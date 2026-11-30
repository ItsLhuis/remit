import { type uploads } from "@/database/schema"

import { type ColumnKey, type TableDeclaration } from "./types"

export const uploadsDataClasses = {
  uploads: {
    class: { fromReferencingColumn: true },
    subject: { fromReferencingColumn: true },
    columns: {
      id: { sensitivity: "normal", freeText: false },
      // Personal: the name a file had on the uploader's disk often carries a person's name.
      filename: { sensitivity: "personal", freeText: false },
      path: { sensitivity: "normal", freeText: false, storage: "file" },
      bucket: { sensitivity: "normal", freeText: false },
      mimeType: { sensitivity: "normal", freeText: false },
      sizeBytes: { sensitivity: "normal", freeText: false },
      checksumSha256: { sensitivity: "normal", freeText: false },
      createdAt: { sensitivity: "normal", freeText: false }
    }
  } satisfies TableDeclaration<ColumnKey<typeof uploads>>
}
